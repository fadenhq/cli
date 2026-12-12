import { PLATFORMS } from "@fadenhq/shared/platforms";
import {
  approvePostSchema,
  createPostSchema,
  listMediaQuerySchema,
  listPostsQuerySchema,
  retryPostSchema,
  setQueueSchema,
  updatePostSchema,
} from "@fadenhq/shared/schemas";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { disconnectAccount } from "./accounts.js";
import type { ApiClient } from "./client.js";
import { findMediaById, uploadMedia } from "./media.js";
import { buildDestinationConfig, listPlatformConstraints, preflight } from "./preflight.js";

/**
 * MCP server as a thin wrapper over the REST API: every tool is one endpoint call, tool input
 * schemas are the SAME Zod validators the API parses with (converted to JSON Schema for the
 * wire, used directly to validate arguments before the request goes out). Runs on stdio via
 * `faden mcp`, authenticating lazily like the CLI (FADEN_API_KEY env or `faden login`) so
 * `tools/list` and offline tools work even without credentials.
 */

interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  offline?: boolean;
  handler: (client: ApiClient | undefined, args: Record<string, unknown>) => Promise<unknown>;
}

function defineTool<S extends z.ZodObject<z.ZodRawShape>>(def: {
  name: string;
  description: string;
  schema: S;
  handler: (client: ApiClient, args: z.infer<S>) => Promise<unknown>;
}): ToolDef {
  return {
    name: def.name,
    description: def.description,
    schema: def.schema,
    handler: (client, args) => def.handler(client!, args as z.infer<S>),
  };
}

function defineOfflineTool<S extends z.ZodObject<z.ZodRawShape>>(def: {
  name: string;
  description: string;
  schema: S;
  handler: (args: z.infer<S>) => unknown | Promise<unknown>;
}): ToolDef {
  return {
    name: def.name,
    description: def.description,
    schema: def.schema,
    offline: true,
    handler: (_client, args) => Promise.resolve(def.handler(args as z.infer<S>)),
  };
}

const postIdSchema = z.object({ postId: z.string().min(1).describe("Post id returned by create_post") }).strict();

function withQuery(path: string, params: Record<string, unknown>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) query.set(key, String(value));
  }
  const qs = query.toString();
  return qs ? `${path}?${qs}` : path;
}

const listPostsInput = listPostsQuerySchema
  .extend({
    limit: z.number().int().min(1).max(100).optional().describe("Page size (default 20)"),
  })
  .strict();

const listMediaInput = listMediaQuerySchema
  .extend({
    limit: z.number().int().min(1).max(100).optional().describe("Page size (default 20)"),
  })
  .strict();

export const TOOLS: ToolDef[] = [
  defineTool({
    name: "create_post",
    description:
      "Create or schedule a unified social-media post that fans out to every listed platform, and " +
      "to every active account of each (e.g. both connected Facebook Pages). Pass accountIds to " +
      "narrow the fan-out to specific accounts. Omit scheduledFor to publish immediately, or set " +
      "draft: true to store without publishing. Use platformConfigurations/accountConfigurations " +
      "to tailor content per target (merge precedence: account > platform > base). Returns postId. " +
      "Poll get_post_status for per-target results. Pass idempotencyKey to make retries safe: " +
      "replaying a key returns the original post (replayed: true) instead of publishing twice.",
    schema: createPostSchema
      .extend({
        idempotencyKey: z
          .string()
          .min(1)
          .max(255)
          .optional()
          .describe("Caller-chosen key, unique per intended post. Replaying it never creates a second post"),
      })
      .strict(),
    handler: (client, args) => {
      // The key travels as a header, not a field — it identifies the request, not the post.
      const { idempotencyKey, ...body } = args;
      if (!idempotencyKey) return client.post("/v1/posts", body);
      return client.post("/v1/posts", body, { headers: { "idempotency-key": idempotencyKey } });
    },
  }),
  defineTool({
    name: "get_post_status",
    description:
      "Post status with the granular per-target breakdown: platform, status, native post id, " +
      "stable errorCode and attempts for each fan-out target.",
    schema: postIdSchema,
    handler: (client, args) => client.get(`/v1/posts/${encodeURIComponent(args.postId)}`),
  }),
  defineTool({
    name: "list_posts",
    description:
      "List posts newest-first with optional status, platform, createdAt (from/to) and " +
      "scheduledFor (scheduledFrom/scheduledTo) filters plus cursor pagination.",
    schema: listPostsInput,
    handler: (client, args) => client.get(withQuery("/v1/posts", args)),
  }),
  defineTool({
    name: "update_post",
    description:
      "Edit a draft or scheduled post before it publishes. Unspecified fields keep their value; " +
      "fails with a conflict once the post is publishing.",
    schema: updatePostSchema.extend(postIdSchema.shape).strict(),
    handler: (client, args) => {
      const { postId, ...body } = args;
      return client.patch(`/v1/posts/${encodeURIComponent(postId)}`, body);
    },
  }),
  defineTool({
    name: "cancel_post",
    description:
      "Cancel a scheduled or draft post, or clear a finished (completed/partial/failed) one from faden. " +
      "Clearing removes only faden's record: anything published stays on the platforms. Fails while publishing. " +
      "Pass reflow: true to pull later queued posts forward into the vacated slot.",
    schema: postIdSchema
      .extend({
        reflow: z.boolean().optional().describe("When true, pull later queued posts forward into the vacated queue slot"),
      })
      .strict(),
    handler: (client, args) => {
      const path = `/v1/posts/${encodeURIComponent(args.postId)}`;
      return client.delete(args.reflow ? `${path}?reflow=true` : path);
    },
  }),
  defineTool({
    name: "retry_post",
    description:
      "Re-publish a failed or partial post's failed targets (all, or the accounts listed in targets by " +
      "id or handle). Completed targets are never re-sent. Fails with account_reconnect_required when a " +
      "target's account was revoked: have the user reconnect it (connect_account) first.",
    schema: retryPostSchema.extend(postIdSchema.shape).strict(),
    handler: (client, args) =>
      client.post(`/v1/posts/${encodeURIComponent(args.postId)}/retry`, args.targets ? { targets: args.targets } : {}),
  }),
  defineTool({
    name: "approve_post",
    description:
      "Approve a draft post after human sign-off: it publishes immediately, or at scheduledFor " +
      "when given (or when the draft already has one in the future). Only drafts can be approved.",
    schema: approvePostSchema.extend(postIdSchema.shape).strict(),
    handler: (client, args) => {
      const body = args.scheduledFor ? { scheduledFor: args.scheduledFor } : {};
      return client.post(`/v1/posts/${encodeURIComponent(args.postId)}/approve`, body);
    },
  }),
  defineTool({
    name: "post_analytics",
    description:
      "Normalized metrics for a published post: latest snapshot plus time series per platform " +
      "target. Integers only, and null means the platform does not expose that metric (never 0).",
    schema: postIdSchema,
    handler: (client, args) => client.get(`/v1/posts/${encodeURIComponent(args.postId)}/analytics`),
  }),
  defineTool({
    name: "list_accounts",
    description:
      "List the workspace's connected social accounts with platform, display name and status. " +
      "Account ids are the keys accepted by accountConfigurations.",
    schema: z.object({}).strict(),
    handler: (client) => client.get("/v1/accounts"),
  }),
  defineTool({
    name: "list_account_boards",
    description:
      "List an account's publish destinations: Pinterest boards (for platformConfigurations.pinterest.boardId) " +
      "or Google Business locations (for platformConfigurations.google_business.locationId).",
    schema: z
      .object({
        accountId: z.string().min(1).describe("Connected account id from list_accounts"),
      })
      .strict(),
    handler: (client, args) => client.get(`/v1/accounts/${encodeURIComponent(args.accountId)}/boards`),
  }),
  defineTool({
    name: "disconnect_account",
    description:
      "Disconnect a social account (by account id or handle). DESTRUCTIVE: the platform grant is " +
      "revoked where possible, faden deletes the stored tokens, and every scheduled post to this " +
      "account fails with account_disconnected; reconnecting needs the user to authorize again. " +
      "Runs as a dry run by default and changes nothing: it returns the account it would " +
      "disconnect. Show that to the user and get their explicit confirmation before calling again " +
      "with dryRun: false. Never disconnect on your own initiative.",
    schema: z
      .object({
        account: z.string().min(1).describe("Account id or handle, from list_accounts"),
        dryRun: z
          .boolean()
          .default(true)
          .describe("true (default) only previews; false disconnects, after the user confirmed"),
      })
      .strict(),
    handler: async (client, args) => {
      const outcome = await disconnectAccount(client, args.account, args.dryRun !== false);
      if (outcome.dryRun) {
        return {
          ...outcome.plan,
          next: "Nothing was changed. Ask the user to confirm, then call disconnect_account again with dryRun: false.",
        };
      }
      return outcome.result;
    },
  }),
  defineTool({
    name: "connect_account",
    description:
      "Connect a social account. For OAuth platforms this returns an authUrl the user must open " +
      "in a browser to authorize, then confirm on the faden page that names the target workspace. " +
      "The account appears in list_accounts once they complete both steps. " +
      "Bluesky instead connects directly: pass identifier (handle) + appPassword (from " +
      "bsky.app Settings → App Passwords) and the account is connected in this call.",
    schema: z
      .object({
        platform: z.enum(PLATFORMS),
        identifier: z.string().min(1).optional().describe("Account handle/email (credential platforms, e.g. bluesky)"),
        appPassword: z.string().min(1).optional().describe("App password (credential platforms, never the main password)"),
      })
      .strict()
      .refine(
        (v) => Boolean(v.identifier) === Boolean(v.appPassword),
        "identifier and appPassword must be provided together (or both omitted for OAuth platforms)",
      ),
    handler: (client, args) => {
      const path = `/v1/accounts/${encodeURIComponent(args.platform)}/connect`;
      if (args.identifier && args.appPassword) {
        return client.post(path, {
          identifier: args.identifier,
          appPassword: args.appPassword,
        });
      }
      return client.post(path);
    },
  }),
  defineTool({
    name: "upload_media",
    description:
      "Upload a local file as post media: registers the asset, uploads the bytes to faden's " +
      "public media host, and returns the publicUrl to use in create_post's mediaUrls.",
    schema: z
      .object({
        filePath: z.string().min(1).describe("Absolute path of the local file to upload"),
        mimeType: z.string().optional().describe("Override the extension-based MIME type guess"),
      })
      .strict(),
    handler: (client, args) => uploadMedia(client, args.filePath, args.mimeType),
  }),
  defineTool({
    name: "list_media",
    description:
      "List uploaded media newest-first with size, status and the posts using each (cursor " +
      "pagination). Use it to find uploads to delete when the media storage quota is full.",
    schema: listMediaInput,
    handler: (client, args) => client.get(withQuery("/v1/media", args)),
  }),
  defineTool({
    name: "delete_media",
    description:
      "Delete an uploaded file and free its storage. Irreversible: its public URL stops working. " +
      "Fails with media_in_use (listing the posts) while a draft, scheduled or publishing post uses it. " +
      "Pass dryRun: true to inspect the upload and its referencing posts without deleting.",
    schema: z
      .object({
        mediaId: z.string().min(1).describe("Media id from list_media or upload_media"),
        dryRun: z
          .boolean()
          .default(false)
          .describe("When true, preview the upload without deleting it"),
      })
      .strict(),
    handler: async (client, args) => {
      const path = `/v1/media/${encodeURIComponent(args.mediaId)}`;
      if (args.dryRun) {
        const target = await findMediaById(client, args.mediaId);
        return {
          dryRun: true,
          mediaId: args.mediaId,
          found: Boolean(target),
          media: target ?? null,
          request: { method: "DELETE", path },
        };
      }
      return client.delete(path);
    },
  }),
  defineTool({
    name: "get_usage",
    description:
      "Workspace consumption against the plan's quotas. Check this before a bulk run: a post that " +
      "would exceed the quota fails with quota_exceeded rather than queueing.",
    schema: z.object({}).strict(),
    handler: (client) => client.get("/v1/usage"),
  }),
  defineTool({
    name: "list_queue_slots",
    description:
      "The recurring posting-queue slots and the next free one. create_post with useQueue: true " +
      "fills the next free slot, and fails with queue_not_configured when no slots exist.",
    schema: z.object({}).strict(),
    handler: (client) => client.get("/v1/queue"),
  }),
  defineTool({
    name: "set_queue_slots",
    description:
      "REPLACE every queue slot with the ones given (this is a PUT, not an append). Read " +
      "list_queue_slots first. Times are wall-clock in the given IANA timezone.",
    schema: setQueueSchema,
    handler: (client, args) => client.put("/v1/queue", args),
  }),
  defineOfflineTool({
    name: "list_platform_constraints",
    description:
      "Per-platform limits: character ceiling, media count, accepted image/video types and byte " +
      "sizes. Answered locally with no API call, so size content with this instead of learning the " +
      "limit from a rejected create_post.",
    schema: z
      .object({ platform: z.enum(PLATFORMS).optional().describe("Only this platform, omit for all") })
      .strict(),
    handler: (args) => listPlatformConstraints(args.platform),
  }),
  defineOfflineTool({
    name: "validate_post",
    description:
      "Dry-run a post against every target platform's constraints without creating anything. " +
      "Runs locally (no API call), so it is free to call before every create_post.",
    schema: z
      .object({
        content: z.string().describe("The post text"),
        platforms: z.array(z.enum(PLATFORMS)).min(1),
        mediaUrls: z.array(z.string().url()).optional(),
        boardId: z.string().optional().describe("Pinterest destination board (required for pinterest)"),
        locationId: z.string().optional().describe("Google Business destination (required for google_business)"),
      })
      .strict(),
    handler: (args) =>
      preflight(
        args.platforms,
        args.content,
        args.mediaUrls ?? [],
        buildDestinationConfig({ boardId: args.boardId, locationId: args.locationId }),
      ),
  }),
];

const TOOL_MAP = new Map<string, ToolDef>(TOOLS.map((tool) => [tool.name, tool]));

/** JSON Schema for the tool listing, derived from the same Zod schema that validates calls. */
export function toolInputJsonSchema(tool: ToolDef): Record<string, unknown> {
  const json = z.toJSONSchema(tool.schema, { target: "draft-07", io: "input" }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

let cachedToolsList:
  | { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> }
  | undefined;

function getToolsList() {
  if (!cachedToolsList) {
    cachedToolsList = {
      tools: TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: toolInputJsonSchema(tool),
      })),
    };
  }
  return cachedToolsList;
}

type ClientProvider = ApiClient | (() => Promise<ApiClient>);

export function buildMcpServer(clientOrLoader: ClientProvider, version = "0.0.0"): Server {
  const server = new Server({ name: "faden", version }, { capabilities: { tools: {} } });

  let resolvedClient: Promise<ApiClient> | undefined;
  const getClient = (): Promise<ApiClient> => {
    if (typeof clientOrLoader !== "function") return Promise.resolve(clientOrLoader);
    if (!resolvedClient) {
      resolvedClient = clientOrLoader().catch((err) => {
        resolvedClient = undefined;
        throw err;
      });
    }
    return resolvedClient;
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => getToolsList());

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const tool = TOOL_MAP.get(req.params.name);
    if (!tool) {
      return { content: [{ type: "text", text: `unknown tool: ${req.params.name}` }], isError: true };
    }
    const parsed = tool.schema.safeParse(req.params.arguments ?? {});
    if (!parsed.success) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: "invalid_arguments", issues: parsed.error.issues }) }],
        isError: true,
      };
    }
    try {
      const api = tool.offline ? undefined : await getClient();
      const result = await tool.handler(api, parsed.data as Record<string, unknown>);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (err) {
      // API errors carry the endpoint + status + body from ApiClient — already agent-readable.
      return { content: [{ type: "text", text: (err as Error).message }], isError: true };
    }
  });

  return server;
}

export async function runMcpServer(client: ClientProvider, version: string): Promise<void> {
  await buildMcpServer(client, version).connect(new StdioServerTransport());
}
