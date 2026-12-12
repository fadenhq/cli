import { type FileHandle, open } from "node:fs/promises";
import { basename } from "node:path";
import { guessMime } from "@fadenhq/shared/media";
import type { ApiClient } from "./client.js";
import { CliError, EXIT } from "./exit.js";

const MULTIPART_CONCURRENCY = 3;

export interface UploadedMedia {
  mediaId: string;
  publicUrl: string;
  mimeType: string;
  fileName: string;
}

/**
 * Upload a local file as post media: reserve the asset, push the bytes, return the public URL to
 * pass to `mediaUrls`. Shared by `faden media upload` and the `upload_media` MCP tool so the two
 * surfaces cannot drift. Files too large for one request (the API says `multipart`) go up in
 * parts with bounded concurrency so memory stays bounded while large uploads finish faster (#160).
 */
export async function uploadMedia(api: ApiClient, filePath: string, mimeTypeOverride?: string): Promise<UploadedMedia> {
  let file: FileHandle;
  try {
    file = await open(filePath, "r");
  } catch (err) {
    throw new CliError(`cannot read ${filePath}: ${(err as Error).message}`, EXIT.validation);
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile()) {
      throw new CliError(`${filePath} is not a regular file`, EXIT.validation);
    }
    const sizeBytes = stat.size;
    if (sizeBytes === 0) {
      throw new CliError(`${filePath} is empty`, EXIT.validation);
    }
    const mimeType = mimeTypeOverride ?? guessMime(filePath);
    const reserved = await api.post<{ mediaId: string; publicUrl: string; multipart?: boolean }>("/v1/media", {
      mimeType,
      sizeBytes,
    });
    if (reserved.multipart) {
      await uploadInParts(api, file, reserved.mediaId, sizeBytes, mimeType);
    } else {
      await api.putRaw(`/v1/media/${encodeURIComponent(reserved.mediaId)}/content`, await readRange(file, 0, sizeBytes), {
        contentType: mimeType,
      });
    }
    return { mediaId: reserved.mediaId, publicUrl: reserved.publicUrl, mimeType, fileName: basename(filePath) };
  } finally {
    await file.close();
  }
}

async function uploadInParts(api: ApiClient, file: FileHandle, mediaId: string, sizeBytes: number, mimeType: string): Promise<void> {
  const encodedId = encodeURIComponent(mediaId);
  const plan = await api.post<{ partSizeBytes: number; partCount: number }>(`/v1/media/${encodedId}/multipart`);
  const parts: Array<{ partNumber: number; etag: string }> = new Array(plan.partCount);
  const inFlight = new Set<Promise<void>>();
  let firstError: unknown;
  try {
    for (let partNumber = 1; partNumber <= plan.partCount; partNumber++) {
      if (firstError !== undefined) throw firstError;
      const offset = (partNumber - 1) * plan.partSizeBytes;
      const length = Math.min(plan.partSizeBytes, sizeBytes - offset);
      const chunk = await readRange(file, offset, length);
      if (firstError !== undefined) throw firstError;
      const task = api
        .putRaw<{ partNumber: number; etag: string }>(`/v1/media/${encodedId}/parts/${partNumber}`, chunk, {
          contentType: mimeType,
        })
        .then(
          (res) => {
            parts[partNumber - 1] = res;
            inFlight.delete(task);
          },
          (err) => {
            firstError ??= err;
            throw err;
          },
        );
      // Mark handled so a rejection while `readRange` is awaited doesn't fire unhandledRejection
      // before `firstError` / `inFlight` is observed; only fulfilled tasks leave `inFlight`.
      task.catch(() => {});
      inFlight.add(task);
      if (inFlight.size >= MULTIPART_CONCURRENCY) {
        await Promise.race(inFlight);
      }
    }
    await Promise.all(inFlight);
    if (firstError !== undefined) throw firstError;
  } catch (err) {
    await Promise.allSettled(inFlight);
    throw firstError ?? err;
  }
  await api.post(`/v1/media/${encodedId}/multipart/complete`, { parts });
}

async function readRange(file: FileHandle, offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const buffer = new Uint8Array(new ArrayBuffer(length));
  let read = 0;
  while (read < length) {
    const { bytesRead } = await file.read(buffer, read, length - read, offset + read);
    if (bytesRead === 0) throw new CliError("file changed size while uploading", EXIT.validation);
    read += bytesRead;
  }
  return buffer;
}

/** Page through `GET /v1/media` until an upload with `mediaId` is found (used by delete dry-runs). */
export async function findMediaById(api: ApiClient, mediaId: string): Promise<{ id: string } | undefined> {
  let cursor: string | null = null;
  do {
    const q = new URLSearchParams({ limit: "100" });
    if (cursor) q.set("cursor", cursor);
    const page: { media: Array<{ id: string }>; nextCursor: string | null } = await api.get(`/v1/media?${q.toString()}`);
    const match = page.media.find((m) => m.id === mediaId);
    if (match) return match;
    cursor = page.nextCursor;
  } while (cursor);
  return undefined;
}
