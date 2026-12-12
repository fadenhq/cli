import { guessMimeFromUrl } from "@fadenhq/shared/media";
import { type PublishOptions, splitOverrideInput } from "@fadenhq/shared/overrides";
import { PLATFORM_CONSTRAINTS, PLATFORMS, type Platform } from "@fadenhq/shared/platforms";
import type { MediaRef } from "@fadenhq/shared/types";
import { validateForPlatform, type ValidationIssue } from "@fadenhq/shared/validate";

export type PreflightOverride = PublishOptions & {
  content?: string;
  mediaUrls?: string[];
};

interface PreflightResult {
  ok: boolean;
  issues: ValidationIssue[];
  /** Media URLs whose type could not be read from the extension, so type limits went unchecked. */
  mediaNotCheckedLocally: string[];
  perPlatform: Array<{ platform: Platform; contentLength: number; maxContentLength: number; ok: boolean }>;
}

/** Build the destination platform configuration for Pinterest (`boardId`) and Google Business (`locationId`). */
export function buildDestinationConfig(opts: {
  boardId?: string;
  locationId?: string;
}): Partial<Record<Platform, PublishOptions>> | undefined {
  const config: Partial<Record<Platform, PublishOptions>> = {};
  if (opts.boardId) config.pinterest = { boardId: opts.boardId };
  if (opts.locationId) config.google_business = { locationId: opts.locationId };
  return Object.keys(config).length > 0 ? config : undefined;
}

/** Return the platform constraint table, optionally narrowed to one platform. */
export function listPlatformConstraints(platform?: Platform) {
  const list = platform ? [platform] : PLATFORMS;
  return list.map((p) => ({ platform: p, ...PLATFORM_CONSTRAINTS[p] }));
}

function toMediaRefs(urls: string[], notChecked: Set<string>): MediaRef[] {
  return urls.map((url) => {
    const mimeType = guessMimeFromUrl(url);
    if (mimeType === null) notChecked.add(url);
    // A known-accepted placeholder keeps the *count* checks honest without asserting a type we
    // cannot know; sizeBytes 0 leaves byte limits to the API, which sees the real asset.
    return { url, mimeType: mimeType ?? "image/jpeg", sizeBytes: 0 };
  });
}

/**
 * Run the same per-platform pre-flight the API runs, entirely offline: `PLATFORM_CONSTRAINTS` ships
 * inside the CLI bundle, so `--dry-run` and `faden validate` cost zero API calls and work logged out.
 *
 * The one thing local checking cannot see is a remote file's real type and size. Extension-derived
 * types are checked; anything unguessable is reported rather than guessed at, so a dry run never
 * invents a failure the API would not raise.
 */
export function preflight(
  platforms: Platform[],
  content: string,
  mediaUrls: string[],
  overridesByPlatform: Partial<Record<Platform, PreflightOverride>> = {},
): PreflightResult {
  const notChecked = new Set<string>();
  let baseMedia: MediaRef[] | undefined;
  const getBaseMedia = () => {
    if (baseMedia === undefined) baseMedia = toMediaRefs(mediaUrls, notChecked);
    return baseMedia;
  };

  const issues: ValidationIssue[] = [];
  const perPlatform = platforms.map((platform) => {
    const rawOverride = overridesByPlatform[platform];
    const { content: overrideContent, mediaUrls: overrideMediaUrls, options } = rawOverride
      ? splitOverrideInput(rawOverride as Record<string, unknown>)
      : { content: undefined, mediaUrls: undefined, options: {} as PublishOptions };
    const effectiveContent = overrideContent ?? content;
    const effectiveMedia = overrideMediaUrls !== undefined ? toMediaRefs(overrideMediaUrls, notChecked) : getBaseMedia();
    const found = validateForPlatform(platform, effectiveContent, effectiveMedia, options);
    issues.push(...found);
    return {
      platform,
      contentLength: effectiveContent.length,
      maxContentLength: PLATFORM_CONSTRAINTS[platform].maxContentLength,
      ok: found.length === 0,
    };
  });

  return { ok: issues.length === 0, issues, mediaNotCheckedLocally: [...notChecked], perPlatform };
}

/** Human-readable rendering for `--output text`. */
export function formatPreflight(result: PreflightResult): string {
  const lines = result.perPlatform.map((p) => {
    const status = p.ok ? "ok" : "FAIL";
    return `${p.platform.padEnd(16)} ${status.padEnd(5)} ${p.contentLength}/${p.maxContentLength} chars`;
  });
  for (const issue of result.issues) lines.push(`  ${issue.platform}: ${issue.code}  ${issue.detail}`);
  if (result.mediaNotCheckedLocally.length > 0) {
    lines.push(`  note: type not checked locally (no extension): ${result.mediaNotCheckedLocally.join(", ")}`);
  }
  return lines.join("\n");
}
