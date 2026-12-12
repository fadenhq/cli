import { z } from "zod";
import { HANDLE_MAX_LENGTH, handlePattern } from "./handles.js";
import { GBP_CTA_TYPES, INSTAGRAM_PLACEMENTS, YOUTUBE_VISIBILITIES } from "./overrides.js";
import { BILLING_MODES } from "./plans.js";
import { ACCEPTED_MEDIA_TYPES, PLATFORMS } from "./platforms.js";
import { isCalendarDate, isValidTimeZone } from "./time.js";
import { MEMBER_ROLES, POST_STATUSES, WEBHOOK_DELIVERY_STATUSES, WEBHOOK_EVENTS } from "./types.js";

export const platformSchema = z.enum(PLATFORMS);

/** IANA timezone string, lightly validated; resolved against the host's tz database at runtime. */
const timezoneSchema = z
  .string()
  .min(1)
  .refine(isValidTimeZone, "invalid IANA timezone");

const mediaUrlSchema = z.string().url();

/**
 * ISO 8601 timestamp with an explicit UTC offset, the one shape every API time field accepts.
 * Seconds and fractions are optional ("2026-07-01T09:00Z" is valid): spelled out here instead of
 * relying on `z.string().datetime()`, whose accepted forms changed between zod releases (4.6
 * started requiring seconds). Values are normalized with `toISOString()` before storage, because
 * timestamps are compared as strings.
 */
const ISO_DATETIME =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

export const isoDateTimeSchema = z
  .string()
  .regex(ISO_DATETIME, "expected an ISO 8601 date-time with an offset, e.g. 2026-07-01T09:00Z")
  .refine(isCalendarDate, "not a real calendar date")
  // Keep the OpenAPI `format` so client generators still map these fields to a date type.
  .meta({ format: "date-time" });

/** Fields every platform override may set: caption + media replacing the base post's. */
const overrideBase = {
  content: z.string().max(63206).optional(),
  mediaUrls: z.array(mediaUrlSchema).max(10).optional(),
};

/** Shared option field validators, reused by per-platform and per-account override schemas. */
const optionFields = {
  placement: z.enum(INSTAGRAM_PLACEMENTS).optional(),
  coverImageUrl: mediaUrlSchema.optional(),
  title: z.string().max(2200).optional(),
  visibility: z.enum(YOUTUBE_VISIBILITIES).optional(),
  draft: z.boolean().optional(),
  isAigc: z.boolean().optional(),
  linkUrl: z.string().url().optional(),
  boardId: z.string().min(1).optional(),
  locationId: z.string().min(1).optional(),
  ctaType: z.enum(GBP_CTA_TYPES).optional(),
};

/**
 * Per-platform override input, strictly typed: a platform override may only set fields its
 * platform understands. Extended alongside each connector (IG placement, YouTube title, …).
 */
const platformConfigurationsSchema = z
  .object({
    x: z.object(overrideBase).strict().optional(),
    linkedin: z.object(overrideBase).strict().optional(),
    facebook: z.object({ ...overrideBase, linkUrl: optionFields.linkUrl }).strict().optional(),
    instagram: z
      .object({ ...overrideBase, placement: optionFields.placement, coverImageUrl: optionFields.coverImageUrl })
      .strict()
      .optional(),
    threads: z.object(overrideBase).strict().optional(),
    tiktok: z
      .object({ ...overrideBase, title: optionFields.title, draft: optionFields.draft, isAigc: optionFields.isAigc })
      .strict()
      .optional(),
    youtube: z
      .object({ ...overrideBase, title: z.string().max(100).optional(), visibility: optionFields.visibility })
      .strict()
      .optional(),
    bluesky: z.object({ ...overrideBase, linkUrl: optionFields.linkUrl }).strict().optional(),
    pinterest: z
      .object({ ...overrideBase, boardId: optionFields.boardId, title: z.string().max(100).optional(), linkUrl: optionFields.linkUrl })
      .strict()
      .optional(),
    google_business: z
      .object({ ...overrideBase, locationId: optionFields.locationId, ctaType: optionFields.ctaType, linkUrl: optionFields.linkUrl })
      .strict()
      .optional(),
  })
  .strict();

export type PlatformConfigurationsInput = z.infer<typeof platformConfigurationsSchema>;

/**
 * Per-account override, keyed by our social-account id. The account's platform is only known at
 * pre-flight, so the value admits the union of all platform fields; fields another platform owns
 * are simply never read by the target's connector.
 */
const accountConfigurationSchema = z
  .object({
    ...overrideBase,
    ...optionFields,
  })
  .strict();

const accountConfigurationsSchema = z.record(z.string(), accountConfigurationSchema);

export type AccountConfigurationsInput = z.infer<typeof accountConfigurationsSchema>;

/** Shared base fields for both `POST /v1/posts` and a bulk CSV import row. */
const postBaseFields = {
  content: z.string().max(63206).default(""),
  platforms: z.array(platformSchema).min(1),
  /**
   * Narrow the fan-out to specific connected accounts, each named by its faden account id or its
   * workspace handle. Omit to fan out to every active account of each targeted platform.
   */
  accountIds: z.array(z.string().min(1)).min(1).optional(),
  mediaUrls: z.array(mediaUrlSchema).max(10).default([]),
  scheduledFor: isoDateTimeSchema.optional(),
  timezone: timezoneSchema.optional(),
  /** Assign the next free posting-queue slot as the schedule (requires configured slots). */
  useQueue: z.boolean().default(false),
  /** When true the post is stored as a draft and never auto-published (HITL safeguard). */
  draft: z.boolean().default(false),
};

const cursorPageFields = {
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().optional(),
};

/** Apply mutual-exclusion queue rules shared by `createPostSchema` and `bulkRowSchema`. */
function withQueueRefines<T extends z.ZodType<{ useQueue: boolean; scheduledFor?: string; draft: boolean }>>(
  schema: T,
  subject: "useQueue" | "queue",
) {
  const plural = subject === "queue" ? "queue rows" : "useQueue posts";
  return schema
    .refine((v) => !(v.useQueue && v.scheduledFor), `${subject} and scheduledFor are mutually exclusive`)
    .refine((v) => !(v.useQueue && v.draft), `${plural} schedule immediately; drafts can't sit in the queue`);
}

/**
 * Body of `POST /v1/posts`. A single standardized payload fans out to every listed platform.
 * Omitting `scheduledFor` means publish as soon as possible.
 */
export const createPostSchema = withQueueRefines(
  z
    .object({
      ...postBaseFields,
      /** Per-platform tailoring (caption/media/platform fields), merged over the base post. */
      platformConfigurations: platformConfigurationsSchema.optional(),
      /** Per-account tailoring keyed by social-account id; wins over platform overrides. */
      accountConfigurations: accountConfigurationsSchema.optional(),
    })
    .strict(),
  "useQueue",
);

/** One weekly recurring posting-queue slot. */
const queueSlotSchema = z
  .object({
    /** 0 = Sunday … 6 = Saturday. */
    weekday: z.number().int().min(0).max(6),
    /** Wall-clock time `HH:MM` (24h), interpreted in the queue's timezone. */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "time must be HH:MM (24h)"),
  })
  .strict();

/** Body of `PUT /v1/queue` — replaces the workspace's posting-queue configuration wholesale. */
export const setQueueSchema = z
  .object({
    timezone: timezoneSchema,
    slots: z.array(queueSlotSchema).min(1).max(56),
  })
  .strict();

export type SetQueueInput = z.infer<typeof setQueueSchema>;

/**
 * Body of `PATCH /v1/posts/:id`. Only draft/scheduled posts are editable; every field is optional
 * and unspecified fields keep their current value.
 */
export const updatePostSchema = z
  .object({
    content: z.string().max(63206).optional(),
    platforms: z.array(platformSchema).min(1).optional(),
    /** Rebuild targets to these accounts (see createPost). Provide with or without `platforms`;
     * either present rebuilds the (still pending) target set. Omit both to keep current targets. */
    accountIds: z.array(z.string().min(1)).min(1).optional(),
    mediaUrls: z.array(mediaUrlSchema).max(10).optional(),
    scheduledFor: isoDateTimeSchema.optional(),
    timezone: timezoneSchema.optional(),
    /** When present, replaces the stored per-platform override map wholesale. */
    platformConfigurations: platformConfigurationsSchema.optional(),
    /** When present, replaces the stored per-account override map wholesale. */
    accountConfigurations: accountConfigurationsSchema.optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, "at least one field required");

/**
 * Body of `POST /v1/posts/:id/approve` (optional): approve a draft, optionally (re)scheduling it.
 * A future `scheduledFor` queues it for that time; none (and none stored) publishes immediately.
 */
export const approvePostSchema = z
  .object({ scheduledFor: isoDateTimeSchema.optional() })
  .strict();

/** Body of `POST /v1/posts/:id/retry`: which targets to retry, by account id or handle (default: every failed one). */
export const retryPostSchema = z
  .object({
    targets: z.array(z.string().min(1)).min(1).max(100).optional(),
  })
  .strict();

/** Query of `GET /v1/posts`: filters + cursor pagination. */
export const listPostsQuerySchema = z
  .object({
    status: z.enum(POST_STATUSES).optional(),
    platform: platformSchema.optional(),
    /** Inclusive `createdAt` lower bound. */
    from: isoDateTimeSchema.optional(),
    /** Exclusive `createdAt` upper bound. */
    to: isoDateTimeSchema.optional(),
    /** Inclusive `scheduledFor` lower bound; posts with no schedule are excluded. */
    scheduledFrom: isoDateTimeSchema.optional(),
    /** Exclusive `scheduledFor` upper bound; posts with no schedule are excluded. */
    scheduledTo: isoDateTimeSchema.optional(),
    ...cursorPageFields,
  })
  .strict();

/**
 * Body of `POST /v1/accounts/{platform}/connect` for credential-connect platforms
 * (see `CREDENTIAL_CONNECT_PLATFORMS`): Bluesky takes a handle/email/DID + app password.
 */
export const credentialsConnectSchema = z
  .object({
    /** Account handle, email, or DID (e.g. `alice.bsky.social`). */
    identifier: z.string().min(1),
    /** App password generated in the platform's settings — never the main account password. */
    appPassword: z.string().min(1),
  })
  .strict();

/** The handle rules from handles.ts as a validator; that module stays zod-free on purpose. */
export const accountHandleSchema = z
  .string()
  .min(1)
  .max(HANDLE_MAX_LENGTH)
  .regex(handlePattern, "handle must be a slug: lowercase letters, digits and single hyphens (no spaces or symbols)");

/** Body of `PATCH /v1/accounts/{id}`: rename an account's workspace-unique handle. */
export const updateAccountSchema = z.object({ handle: accountHandleSchema }).strict();

/** Body of `POST /v1/workspaces` (admin bootstrap). */
export const createWorkspaceSchema = z
  .object({
    name: z.string().min(1).max(120),
    /** Seeds an admin invite: this email becomes workspace admin on first dashboard login. */
    ownerEmail: z.string().email().optional(),
  })
  .strict();

const nameOnlySchema = z.object({ name: z.string().min(1).max(120) }).strict();

/** Body of `POST /v1/me/workspaces` (self-serve signup, #84). */
export const createOwnedWorkspaceSchema = nameOnlySchema;

/** Body of `POST /v1/admin/workspaces/{id}/billing-mode` (operator sandbox toggle, #23). */
export const setBillingModeSchema = z.object({ mode: z.enum(BILLING_MODES) }).strict();

/** Body of `POST /v1/keys`: mint a named workspace API key. */
export const createApiKeySchema = nameOnlySchema;

export { MEMBER_ROLES, type MemberRole } from "./types.js";

/** Body of `POST /v1/members/invites`: invite an email to the workspace. */
export const inviteMemberSchema = z
  .object({
    email: z.string().email(),
    role: z.enum(MEMBER_ROLES).default("member"),
  })
  .strict();

/** Body of `PATCH /v1/members/{userId}`: change a member's role. */
export const updateMemberSchema = z.object({ role: z.enum(MEMBER_ROLES) }).strict();

/**
 * Body of `PUT /v1/sso`: configure a Scale workspace's OIDC SSO connection (#89). The client
 * secret is write-only — it is stored encrypted and never returned. `emailDomain` is the bare
 * domain colleagues sign in under (no `@`).
 */
export const ssoConnectionSchema = z
  .object({
    issuer: z.string().url(),
    clientId: z.string().min(1).max(400),
    clientSecret: z.string().min(1).max(400),
    emailDomain: z
      .string()
      .min(1)
      .max(253)
      .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, "must be a bare email domain, e.g. acme.com"),
    defaultRole: z.enum(MEMBER_ROLES).default("member"),
  })
  .strict();

/** `http://` followed by a loopback host and then a port, path, query, fragment or the end. */
const LOOPBACK_HTTP = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

/** True for an `http://` URL on a loopback host, the one plain-http webhook URL allowed in dev. */
export function isLoopbackHttpUrl(value: string): boolean {
  return LOOPBACK_HTTP.test(value);
}

/**
 * A webhook delivery URL (#152): `https:` only, so signed payloads never cross the network in
 * plaintext. Plain `http:` passes here for loopback hosts, the one place it can be useful (a
 * receiver next to `wrangler dev`); the API refuses those too outside local dev. Everything
 * else, `file:`/`ftp:` included, is rejected.
 */
export const webhookUrlSchema = z
  .string()
  .url()
  .refine((value) => /^https:\/\//i.test(value) || isLoopbackHttpUrl(value), "webhook URLs must use https (http is only allowed for localhost)")
  .meta({ format: "uri" });

/** Body of `POST /v1/webhooks`: register a delivery endpoint for signed status events. */
export const createWebhookSchema = z
  .object({
    url: webhookUrlSchema,
    /** Event types to deliver; omit to subscribe to all events. */
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).optional(),
  })
  .strict();

/**
 * Body of `PATCH /v1/webhooks/:id`. Every field optional (send only what changes); `events: null`
 * clears the filter back to "every event", which an empty array cannot express. `status` pauses an
 * endpoint or brings one back after faden disabled it for repeated failures — re-activating also
 * clears the failure count, so a fixed receiver starts from a clean slate.
 */
export const updateWebhookSchema = z
  .object({
    url: webhookUrlSchema.optional(),
    events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).nullable().optional(),
    status: z.enum(["active", "disabled"]).optional(),
  })
  .strict()
  .refine((v) => v.url !== undefined || v.events !== undefined || v.status !== undefined, {
    message: "provide url, events, status, or a combination",
  });

/** Query of `GET /v1/media`: uploaded assets, newest first, cursor pagination. */
export const listMediaQuerySchema = z.object(cursorPageFields).strict();

/** Query of `GET /v1/webhooks/:id/deliveries`: state filter + cursor pagination. */
export const listWebhookDeliveriesQuerySchema = z
  .object({
    status: z.enum(WEBHOOK_DELIVERY_STATUSES).optional(),
    ...cursorPageFields,
  })
  .strict();

/** Body of `POST /v1/media`: reserve an R2 object before uploading bytes. */
export const registerMediaSchema = z
  .object({
    mimeType: z.enum(ACCEPTED_MEDIA_TYPES),
    sizeBytes: z.number().int().positive(),
    /** Video length; declare it so pre-flight can enforce per-platform duration limits (media is pass-through and never probed). */
    durationSeconds: z.number().positive().optional(),
  })
  .strict();

/** Body of `POST /v1/media/{id}/multipart/complete`: every part's number and the etag its PUT returned. */
export const completeMultipartSchema = z
  .object({
    parts: z
      .array(z.object({ partNumber: z.number().int().min(1), etag: z.string().min(1) }).strict())
      .min(1)
      .max(10000),
  })
  .strict();

/** One row of a bulk CSV import after parsing. */
export const bulkRowSchema = withQueueRefines(z.object(postBaseFields).strict(), "queue");

export type BulkRowInput = z.infer<typeof bulkRowSchema>;
