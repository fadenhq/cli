import { describe, expect, it } from "vitest";
import {
  MEDIA_PART_SIZE_BYTES,
  PLATFORM_CONSTRAINTS,
  PLATFORMS,
  isPlatform,
  mediaPartCount,
  mediaPartSize,
  missingMediaScopes,
} from "./platforms.js";
import { ERROR_CODES, isRetryable } from "./types.js";

describe("missingMediaScopes (#157)", () => {
  it("reports X grants without media.write", () => {
    expect(missingMediaScopes("x", "tweet.read tweet.write users.read offline.access")).toEqual(["media.write"]);
    expect(missingMediaScopes("x", "tweet.read tweet.write users.read media.write offline.access")).toEqual([]);
  });

  it("treats an unrecorded grant as unknown, and other platforms as needing nothing", () => {
    expect(missingMediaScopes("x", null)).toEqual([]);
    expect(missingMediaScopes("linkedin", "openid profile")).toEqual([]);
  });
});

describe("isPlatform, mediaPart*, isRetryable, and constraint invariants (#212)", () => {
  it("validates known and unknown platforms", () => {
    for (const p of PLATFORMS) expect(isPlatform(p)).toBe(true);
    expect(isPlatform("twitter")).toBe(false);
    expect(isPlatform("")).toBe(false);
  });

  it("computes multipart counts and part byte sizes accurately", () => {
    expect(mediaPartCount(0)).toBe(1);
    expect(mediaPartCount(1)).toBe(1);
    expect(mediaPartCount(MEDIA_PART_SIZE_BYTES)).toBe(1);
    expect(mediaPartCount(MEDIA_PART_SIZE_BYTES + 1)).toBe(2);

    const total = MEDIA_PART_SIZE_BYTES + 1234;
    expect(mediaPartSize(total, 1)).toBe(MEDIA_PART_SIZE_BYTES);
    expect(mediaPartSize(total, 2)).toBe(1234);
  });

  it("classifies retryable vs permanent error codes", () => {
    for (const code of ERROR_CODES) {
      expect(isRetryable(code)).toBe(code === "rate_limited" || code === "upstream_unavailable");
    }
  });

  it("satisfies structural invariants across PLATFORM_CONSTRAINTS", () => {
    for (const platform of PLATFORMS) {
      const c = PLATFORM_CONSTRAINTS[platform];
      expect(c.maxContentLength).toBeGreaterThan(0);
      expect(c.maxMediaCount).toBeGreaterThan(0);
      expect(c.allowsImages).toBe(c.maxImageBytes > 0);
      expect(c.allowsVideo).toBe(c.maxVideoBytes > 0);
      if (c.allowsImages) expect(c.acceptedImageTypes.length).toBeGreaterThan(0);
      if (c.allowsVideo) expect(c.acceptedVideoTypes.length).toBeGreaterThan(0);
      if (c.requiresMedia) expect(c.allowsImages || c.allowsVideo).toBe(true);
    }
  });
});
