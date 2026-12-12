import { describe, expect, it } from "vitest";
import { planIssuesForPlatform, validateForPlatform } from "./validate.js";
import type { MediaRef } from "./types.js";

const jpeg = (sizeBytes: number): MediaRef => ({ url: "https://cdn.example/a.jpg", mimeType: "image/jpeg", sizeBytes });

describe("validateForPlatform", () => {
  it("accepts a short text-only post on X", () => {
    expect(validateForPlatform("x", "hello world", [])).toEqual([]);
  });

  it("rejects content longer than the X limit", () => {
    const issues = validateForPlatform("x", "a".repeat(281), []);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe("content_too_long");
  });

  it("requires media on Instagram", () => {
    const issues = validateForPlatform("instagram", "caption", []);
    expect(issues.map((i) => i.code)).toContain("media_required");
  });

  it("rejects an oversized image on Instagram", () => {
    const issues = validateForPlatform("instagram", "caption", [jpeg(50 * 1024 * 1024)]);
    expect(issues.map((i) => i.code)).toContain("media_too_large");
  });

  it("rejects an unsupported media type on TikTok (images not allowed)", () => {
    const issues = validateForPlatform("tiktok", "vid", [jpeg(1000)]);
    expect(issues.map((i) => i.code)).toContain("media_unsupported");
  });

  it("passes the same asset for one platform and rejects it for another, naming the limit", () => {
    const sixMb = jpeg(6 * 1024 * 1024); // over X's 5 MB image cap, under Instagram's 8 MB
    expect(validateForPlatform("instagram", "caption", [sixMb])).toEqual([]);
    const issues = validateForPlatform("x", "caption", [sixMb]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe("media_too_large");
    expect(issues[0]?.platform).toBe("x");
    expect(issues[0]?.detail).toContain(String(5 * 1024 * 1024));
  });

  it("enforces video duration limits when the duration is declared", () => {
    const video: MediaRef = {
      url: "https://cdn.example/a.mp4",
      mimeType: "video/mp4",
      sizeBytes: 1000,
      durationSeconds: 200,
    };
    expect(validateForPlatform("facebook", "v", [video])).toEqual([]); // 240 min limit
    const issues = validateForPlatform("x", "v", [video]); // 140 s limit
    expect(issues.map((i) => i.code)).toContain("media_too_long");
  });

  it("lets undeclared durations pass (media is never probed)", () => {
    const video: MediaRef = { url: "https://cdn.example/a.mp4", mimeType: "video/mp4", sizeBytes: 1000 };
    expect(validateForPlatform("x", "v", [video])).toEqual([]);
  });

  it("requires a destination board on Pinterest, satisfied via merged options", () => {
    const image: MediaRef = { url: "https://cdn.example/a.jpg", mimeType: "image/jpeg", sizeBytes: 1000 };
    expect(validateForPlatform("pinterest", "pin", [image]).map((i) => i.code)).toEqual(["board_required"]);
    expect(validateForPlatform("pinterest", "pin", [image], { boardId: "b1" })).toEqual([]);
  });

  it("rejects video on Pinterest (image-only connector)", () => {
    const video: MediaRef = { url: "https://cdn.example/a.mp4", mimeType: "video/mp4", sizeBytes: 1000 };
    const issues = validateForPlatform("pinterest", "pin", [video], { boardId: "b1" });
    expect(issues.map((i) => i.code)).toContain("media_unsupported");
  });

  it("matches LinkedIn v1 connector limits (single image, no video) (#224)", () => {
    const video: MediaRef = { url: "https://cdn.example/a.mp4", mimeType: "video/mp4", sizeBytes: 1000 };
    expect(validateForPlatform("linkedin", "post", [video]).map((i) => i.code)).toContain("media_unsupported");
    expect(validateForPlatform("linkedin", "post", [jpeg(1000), jpeg(1000)]).map((i) => i.code)).toContain("too_many_media");
    expect(validateForPlatform("linkedin", "post", [jpeg(1000)])).toEqual([]);
  });

  it("matches Threads v1 connector limit (single attachment) (#224)", () => {
    expect(validateForPlatform("threads", "post", [jpeg(1000), jpeg(1000)]).map((i) => i.code)).toContain("too_many_media");
    expect(validateForPlatform("threads", "post", [jpeg(1000)])).toEqual([]);
  });

  it("rejects mixed image+video and multiple videos on Facebook (#224)", () => {
    const video: MediaRef = { url: "https://cdn.example/a.mp4", mimeType: "video/mp4", sizeBytes: 1000 };
    expect(validateForPlatform("facebook", "post", [jpeg(1000), video]).map((i) => i.code)).toContain("media_unsupported");
    expect(validateForPlatform("facebook", "post", [video, video]).map((i) => i.code)).toContain("media_unsupported");
    expect(validateForPlatform("facebook", "post", [jpeg(1000), jpeg(1000)])).toEqual([]);
    expect(validateForPlatform("facebook", "post", [video])).toEqual([]);
  });

  it("requires linkUrl for non-CALL Google Business CTAs (#224)", () => {
    expect(
      validateForPlatform("google_business", "post", [], { locationId: "locations/1", ctaType: "LEARN_MORE" }).map((i) => i.code),
    ).toEqual(["link_required"]);
    expect(
      validateForPlatform("google_business", "post", [], {
        locationId: "locations/1",
        ctaType: "LEARN_MORE",
        linkUrl: "https://example.com",
      }),
    ).toEqual([]);
    expect(validateForPlatform("google_business", "post", [], { locationId: "locations/1", ctaType: "CALL" })).toEqual([]);
  });

  it("enforces google_business location_required, exact boundaries, and unknown MIME types (#212)", () => {
    expect(validateForPlatform("google_business", "hello", []).map((i) => i.code)).toEqual(["location_required"]);
    // Exact boundary values pass
    expect(validateForPlatform("x", "a".repeat(280), [jpeg(5 * 1024 * 1024)])).toEqual([]);
    const exactVid: MediaRef = { url: "https://cdn.example/v.mp4", mimeType: "video/mp4", sizeBytes: 1000, durationSeconds: 140 };
    expect(validateForPlatform("x", "ok", [exactVid])).toEqual([]);
    // Non-image, non-video MIME type is rejected as media_unsupported
    const pdf: MediaRef = { url: "https://cdn.example/doc.pdf", mimeType: "application/pdf", sizeBytes: 1000 };
    expect(validateForPlatform("x", "doc", [pdf]).map((i) => i.code)).toContain("media_unsupported");
  });
});

describe("planIssuesForPlatform", () => {
  it("gates a platform the free plan does not include", () => {
    const issues = planIssuesForPlatform("free", "x");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe("platform_not_in_plan");
    // Word for word what POST /v1/posts answers, so pre-flight and rejection read alike.
    expect(issues[0]?.detail).toBe("x is not included in the free plan. Upgrade to post there");
  });

  it("passes a platform the free plan does include", () => {
    expect(planIssuesForPlatform("free", "instagram")).toEqual([]);
  });

  it("gates nothing on a plan with no platform list", () => {
    expect(planIssuesForPlatform("pro", "x")).toEqual([]);
    expect(planIssuesForPlatform("scale", "pinterest")).toEqual([]);
  });
});
