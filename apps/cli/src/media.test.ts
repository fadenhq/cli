import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./client.js";
import { uploadMedia } from "./media.js";

describe("uploadMedia", () => {
  it("reserves the asset then uploads the bytes with the right content type", async () => {
    const dir = await mkdtemp(join(tmpdir(), "faden-media-"));
    const file = join(dir, "shot.png");
    await writeFile(file, Buffer.from([1, 2, 3, 4]));

    const post = vi.fn().mockResolvedValue({ mediaId: "med_1", publicUrl: "https://media.faden.io/med_1" });
    const putRaw = vi.fn().mockResolvedValue({});
    const api = { post, putRaw } as unknown as ApiClient;

    const result = await uploadMedia(api, file);

    expect(post).toHaveBeenCalledWith("/v1/media", { mimeType: "image/png", sizeBytes: 4 });
    expect(putRaw).toHaveBeenCalledWith("/v1/media/med_1/content", expect.any(Uint8Array), {
      contentType: "image/png",
    });
    expect(result).toMatchObject({ mediaId: "med_1", publicUrl: "https://media.faden.io/med_1", fileName: "shot.png" });
  });

  it("honours an explicit mime type over the extension", async () => {
    const dir = await mkdtemp(join(tmpdir(), "faden-media-"));
    const file = join(dir, "clip.bin");
    await writeFile(file, Buffer.from([0]));
    const api = {
      post: vi.fn().mockResolvedValue({ mediaId: "m", publicUrl: "u" }),
      putRaw: vi.fn().mockResolvedValue({}),
    } as unknown as ApiClient;

    const result = await uploadMedia(api, file, "video/mp4");
    expect(result.mimeType).toBe("video/mp4");
  });

  it("uploads a file the API flags as multipart in parts, then completes with every etag (#160)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "faden-media-"));
    const file = join(dir, "big.mp4");
    const bytes = Buffer.from(Array.from({ length: 10 }, (_, i) => i));
    await writeFile(file, bytes);

    const post = vi.fn(async (path: string) => {
      if (path === "/v1/media") return { mediaId: "m", publicUrl: "u", multipart: true };
      if (path === "/v1/media/m/multipart") return { partSizeBytes: 4, partCount: 3 };
      return { mediaId: "m", publicUrl: "u", sizeBytes: 10 };
    });
    const sent: Array<[string, number[]]> = [];
    const putRaw = vi.fn(async (path: string, body: Uint8Array) => {
      sent.push([path, [...body]]);
      return { partNumber: sent.length, etag: `e${sent.length}` };
    });
    await uploadMedia({ post, putRaw } as unknown as ApiClient, file);

    expect(sent).toEqual([
      ["/v1/media/m/parts/1", [0, 1, 2, 3]],
      ["/v1/media/m/parts/2", [4, 5, 6, 7]],
      ["/v1/media/m/parts/3", [8, 9]],
    ]);
    expect(post).toHaveBeenLastCalledWith("/v1/media/m/multipart/complete", {
      parts: [
        { partNumber: 1, etag: "e1" },
        { partNumber: 2, etag: "e2" },
        { partNumber: 3, etag: "e3" },
      ],
    });
  });

  it("reports an unreadable file as a validation error, not a crash", async () => {
    const api = { post: vi.fn(), putRaw: vi.fn() } as unknown as ApiClient;
    await expect(uploadMedia(api, "/definitely/not/here.png")).rejects.toThrow(/cannot read/);
  });

  it("rejects empty files and directories before calling the API", async () => {
    const dir = await mkdtemp(join(tmpdir(), "faden-media-"));
    const empty = join(dir, "empty.png");
    await writeFile(empty, Buffer.alloc(0));
    const api = { post: vi.fn(), putRaw: vi.fn() } as unknown as ApiClient;

    await expect(uploadMedia(api, empty)).rejects.toThrow(/empty/);
    await expect(uploadMedia(api, dir)).rejects.toThrow(/not a regular file/);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("preserves ascending partNumber order in multipart complete when parts finish out of order", async () => {
    const dir = await mkdtemp(join(tmpdir(), "faden-media-"));
    const file = join(dir, "big.mp4");
    await writeFile(file, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));

    const post = vi.fn(async (path: string) => {
      if (path === "/v1/media") return { mediaId: "m/1", publicUrl: "u", multipart: true };
      if (path === "/v1/media/m%2F1/multipart") return { partSizeBytes: 4, partCount: 3 };
      return {};
    });
    const putRaw = vi.fn(async (path: string) => {
      const partNumber = Number(path.split("/").pop());
      // Part 1 finishes last, part 3 finishes first.
      await new Promise((r) => setTimeout(r, (4 - partNumber) * 10));
      return { partNumber, etag: `e${partNumber}` };
    });

    await uploadMedia({ post, putRaw } as unknown as ApiClient, file);
    expect(post).toHaveBeenLastCalledWith("/v1/media/m%2F1/multipart/complete", {
      parts: [
        { partNumber: 1, etag: "e1" },
        { partNumber: 2, etag: "e2" },
        { partNumber: 3, etag: "e3" },
      ],
    });
  });

  it("surfaces a failed part upload immediately without calling multipart/complete", async () => {
    const dir = await mkdtemp(join(tmpdir(), "faden-media-"));
    const file = join(dir, "fail.mp4");
    await writeFile(file, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));

    const post = vi.fn(async (path: string) => {
      if (path === "/v1/media") return { mediaId: "m1", publicUrl: "u", multipart: true };
      if (path === "/v1/media/m1/multipart") return { partSizeBytes: 4, partCount: 3 };
      return {};
    });
    const putRaw = vi.fn(async (path: string) => {
      if (path.endsWith("/parts/1")) throw new Error("part 1 network reset");
      return { partNumber: Number(path.split("/").pop()), etag: "ok" };
    });

    await expect(uploadMedia({ post, putRaw } as unknown as ApiClient, file)).rejects.toThrow("part 1 network reset");
    expect(post).not.toHaveBeenCalledWith("/v1/media/m1/multipart/complete", expect.anything());
  });
});
