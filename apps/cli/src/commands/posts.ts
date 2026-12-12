import { isPlatform, type Platform } from "@fadenhq/shared/platforms";
import { Command } from "commander";
import { ApiError } from "../client.js";
import { CliError, EXIT } from "../exit.js";
import { resolveInput } from "../input.js";
import { emit, formatTable, hint } from "../output.js";
import { formatPreflight, preflight, type PreflightOverride } from "../preflight.js";
import { toIsoUtc } from "../time.js";
import { type CliContext, collectList, emitPaginated, ep, parseCommaList, parsePlatforms } from "./shared.js";

/** Repeatable `--caption platform=text` collector. */
function collectCaption(value: string, prev: Record<string, string>): Record<string, string> {
  const eq = value.indexOf("=");
  const platform = eq === -1 ? "" : value.slice(0, eq).trim();
  if (!isPlatform(platform)) {
    throw new CliError(`--caption expects <platform>=<text> with a valid platform, got: ${value}`, EXIT.validation);
  }
  return { ...prev, [platform]: value.slice(eq + 1) };
}

/** `--config` escape hatch: raw JSON with platformConfigurations / accountConfigurations. */
function parseConfigJson(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new CliError(`--config must be valid JSON (or "@file.json" / "-" for stdin)`, EXIT.validation);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CliError('--config must be a JSON object like {"platformConfigurations": {...}}', EXIT.validation);
  }
  return parsed as Record<string, unknown>;
}

/** Merge --caption/--config into the request body's configuration fields. */
function applyConfigOptions(
  body: Record<string, unknown>,
  opts: { caption?: Record<string, string>; config?: Record<string, unknown> },
): void {
  if (opts.config) {
    if (opts.config.platformConfigurations) body.platformConfigurations = opts.config.platformConfigurations;
    if (opts.config.accountConfigurations) body.accountConfigurations = opts.config.accountConfigurations;
  }
  if (opts.caption && Object.keys(opts.caption).length > 0) {
    const platformCfg = { ...(body.platformConfigurations as Record<string, Record<string, unknown>> | undefined) };
    for (const [platform, content] of Object.entries(opts.caption)) {
      platformCfg[platform] = { ...platformCfg[platform], content };
    }
    body.platformConfigurations = platformCfg;
  }
}

function setPlatformOption(body: Record<string, unknown>, platform: string, key: string, value: string): void {
  const platformCfg = { ...(body.platformConfigurations as Record<string, Record<string, unknown>> | undefined) };
  platformCfg[platform] = { ...platformCfg[platform], [key]: value };
  body.platformConfigurations = platformCfg;
}

/**
 * `--content` and `--config` accept a literal, `-` for stdin, or `@path` for a file — the same
 * convention everywhere, so pipelines compose without shell-escaping multi-line text. Both stay
 * unparsed strings until here: a commander option parser runs too early to reach a file or stdin.
 */
async function resolveContentOptions(opts: {
  content?: string;
  config?: string;
}): Promise<{ content?: string; config?: Record<string, unknown> }> {
  const content = opts.content === undefined ? undefined : await resolveInput(opts.content);
  const config = opts.config === undefined ? undefined : parseConfigJson(await resolveInput(opts.config));
  return { content, config };
}

interface PostOptions {
  platforms: Platform[];
  content: string;
  accounts?: string[];
  media?: string[];
  at?: string;
  queue: boolean;
  draft: boolean;
  caption: Record<string, string>;
  board?: string;
  location?: string;
  config?: string;
  dryRun: boolean;
  idempotencyKey?: string;
}

interface AnalyticsTeaser {
  snapshotCount: number;
  since: string | null;
  until: string | null;
}

/** A 402 `plan_required` error body, or null for any other failure. */
function planRequired(err: unknown): { requiredPlan: string | null; teaser: AnalyticsTeaser } | null {
  if (err instanceof ApiError && err.status === 402 && err.body.error === "plan_required") {
    return {
      requiredPlan: (err.body.requiredPlan as string | null) ?? null,
      teaser: err.body.teaser as AnalyticsTeaser,
    };
  }
  return null;
}

interface AnalyticsResponse {
  postId: string;
  targets: Array<{
    platform: string;
    status: string;
    latest: { capturedAt: string; metrics: Record<string, number | null> } | null;
  }>;
}

function formatAnalytics(res: AnalyticsResponse): string {
  const metricColumns = ["impressions", "likes", "comments", "shares", "videoViews"];
  const header = ["platform", ...metricColumns, "capturedAt"];
  const rows = res.targets.map((t) => [
    t.platform,
    ...metricColumns.map((m) => String(t.latest?.metrics[m] ?? "-")),
    t.latest?.capturedAt ?? `no snapshot yet (target ${t.status})`,
  ]);
  return formatTable(header, rows);
}

/**
 * `faden posts create`, also reachable as `faden post`. Both names build the same Command so the
 * legacy top-level verb cannot drift from the canonical resource-first form.
 */
function makePostCreateCommand(ctx: CliContext, name: string, display = `posts ${name}`, aliasNote = ""): Command {
  return new Command(name)
    .description(`Publish or schedule a post across platforms${aliasNote}`)
    .requiredOption("-p, --platforms <list>", "comma-separated platforms", parsePlatforms)
    .option("-c, --content <text>", 'post text, or "-" for stdin and "@file.txt" for a file', "")
    .option(
      "--accounts <refs>",
      "comma-separated account ids or handles to narrow the fan-out (default: every account of each platform)",
      parseCommaList,
    )
    .option("-m, --media <urls>", "comma-separated public media URLs", parseCommaList)
    .option("--at <when>", 'schedule time, e.g. "2026-07-01T09:00 America/New_York" or ISO 8601')
    .option("--queue", "schedule into the next free posting-queue slot (see: faden queue)", false)
    .option("--draft", "store as a draft (do not auto-publish)", false)
    .option("--caption <platform=text>", "per-platform caption override (repeatable)", collectCaption, {})
    .option("--board <boardId>", "Pinterest destination board (see: faden accounts boards <accountId>)")
    .option("--location <locationId>", "Google Business destination location (see: faden accounts boards <accountId>)")
    .option("--config <json>", 'platformConfigurations/accountConfigurations as JSON, or "@file.json" or "-"')
    .option("--dry-run", "validate locally and print the request body, publishing nothing", false)
    .option(
      "--idempotency-key <key>",
      "retry-safe key: replaying it returns the original post instead of publishing twice",
    )
    .addHelpText(
      "after",
      `
Examples:
  faden ${display} -p x,linkedin -c "Shipping today"
  faden ${display} -p x -c "…" --at "2026-07-01T09:00 America/New_York"
  faden ${display} -p x,linkedin -c "Long version" --caption x="Short punchy version"
  faden ${display} -p pinterest -c "Pin it" -m https://cdn.example/a.jpg --board <boardId>
  faden ${display} -p x -c - < announcement.txt          multi-line text without shell escaping
  faden ${display} -p x -c "…" --dry-run                 offline validation, zero API calls
  faden ${display} -p x -c "…" --idempotency-key ship-42 safe to retry after a timeout
  faden ${display} -p x,linkedin -c "for review" --draft then: faden posts approve <postId>`,
    )
    .action(async (opts: PostOptions) => {
      const resolved = await resolveContentOptions(opts);
      const content = resolved.content ?? "";

      const body: Record<string, unknown> = {
        content,
        platforms: opts.platforms,
        mediaUrls: opts.media ?? [],
        draft: opts.draft,
      };
      if (opts.accounts) body.accountIds = opts.accounts;
      if (opts.queue) body.useQueue = true;
      if (opts.at) {
        const { scheduledFor, timezone } = toIsoUtc(opts.at);
        body.scheduledFor = scheduledFor;
        if (timezone) body.timezone = timezone;
      }
      applyConfigOptions(body, { caption: opts.caption, config: resolved.config });
      if (opts.board) setPlatformOption(body, "pinterest", "boardId", opts.board);
      if (opts.location) setPlatformOption(body, "google_business", "locationId", opts.location);

      if (opts.dryRun) {
        const platformCfg = (body.platformConfigurations ?? {}) as Partial<Record<Platform, PreflightOverride>>;
        const result = preflight(opts.platforms, content, (opts.media ?? []) as string[], platformCfg);
        emit({ dryRun: true, ...result, request: { method: "POST", path: "/v1/posts", body } }, () =>
          `${formatPreflight(result)}\n\nwould POST /v1/posts\n${JSON.stringify(body, null, 2)}`,
        );
        if (!result.ok) process.exitCode = EXIT.validation;
        return;
      }

      const api = await ctx.client();
      const res = await api.post<{ postId: string; replayed?: boolean }>("/v1/posts", body, {
        headers: opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : undefined,
      });
      emit(res);
      hint(`faden posts get ${res.postId}`, `faden posts analytics ${res.postId}`);
    });
}

function makePostsGetCommand(ctx: CliContext, name: string, display = `posts ${name}`, aliasNote = ""): Command {
  return new Command(name)
    .argument("<postId>")
    .description(`Show a post's status and per-platform results${aliasNote}`)
    .addHelpText(
      "after",
      `
Examples:
  faden ${display} pst_abc123
  faden ${display} pst_abc123 | jq -r '.targets[] | "\\(.platform) \\(.status)"'`,
    )
    .action(async (postId: string) => {
      const api = await ctx.client();
      emit(await api.get(`/v1/posts/${ep(postId)}`));
      hint(`faden posts analytics ${postId}`, `faden posts edit ${postId} -c "…"`);
    });
}

function makeAnalyticsCommand(ctx: CliContext, name: string, aliasNote = ""): Command {
  return new Command(name)
    .argument("<postId>")
    .description(`Per-platform metrics for a post (latest snapshot per target, where - means not exposed)${aliasNote}`)
    .addHelpText(
      "after",
      `
Examples:
  faden posts analytics pst_abc123
  faden posts analytics pst_abc123 --output json | jq '.targets[].latest.metrics'

Analytics is a paid feature. On a free plan this exits 5 with an upgrade hint.`,
    )
    .action(async (postId: string) => {
      const api = await ctx.client();
      let res: AnalyticsResponse;
      try {
        res = await api.get<AnalyticsResponse>(`/v1/posts/${ep(postId)}/analytics`);
      } catch (err) {
        // Analytics is a paid feature (#87): translate the 402 teaser into a plain upgrade hint.
        const gated = planRequired(err);
        if (!gated) throw err;
        const { requiredPlan, teaser } = gated;
        const collected =
          teaser.snapshotCount > 0
            ? `${teaser.snapshotCount} snapshot(s) collected${teaser.since ? ` since ${teaser.since.slice(0, 10)}` : ""}`
            : "no snapshots collected yet";
        throw new CliError(
          `Analytics is not on your plan. Upgrade to ${requiredPlan ?? "a paid plan"} to see it (${collected}).`,
          EXIT.rateLimited,
        );
      }
      emit(res, formatAnalytics);
    });
}

export function registerPostCommands(program: Command, ctx: CliContext): void {
  const postsCmd = program.command("posts").description("Create, inspect and manage posts");

  postsCmd.addCommand(makePostCreateCommand(ctx, "create"));
  program.addCommand(makePostCreateCommand(ctx, "post", "post", " (alias for `faden posts create`)"));

  postsCmd.addCommand(makePostsGetCommand(ctx, "get"));
  program.addCommand(makePostsGetCommand(ctx, "status", "status", " (alias for `faden posts get`)"), { hidden: true });

  postsCmd
    .command("list")
    .description("List posts, newest first")
    .option("--status <status>", "filter: draft|scheduled|publishing|completed|partial|failed")
    .option("--platform <platform>", "filter by target platform")
    .option("--from <iso>", "createdAt lower bound (inclusive, ISO 8601)")
    .option("--to <iso>", "createdAt upper bound (exclusive, ISO 8601)")
    .option("--scheduled-from <iso>", "scheduledFor lower bound (inclusive, ISO 8601)")
    .option("--scheduled-to <iso>", "scheduledFor upper bound (exclusive, ISO 8601)")
    .option("--limit <n>", "page size (max 100)", "20")
    .option("--cursor <cursor>", "pagination cursor from the previous page")
    .option("--all", "follow the cursor and return every matching post", false)
    .addHelpText(
      "after",
      `
Examples:
  faden posts list --status scheduled
  faden posts list --platform x --limit 100
  faden posts list --status failed --all           follows the cursor for you
  faden posts list --from 2026-07-01T00:00:00Z --to 2026-08-01T00:00:00Z
  faden posts list --scheduled-from 2026-08-01T00:00:00Z --scheduled-to 2026-09-01T00:00:00Z
                                                   what goes out in August`,
    )
    .action(
      async (opts: {
        status?: string;
        platform?: string;
        from?: string;
        to?: string;
        scheduledFrom?: string;
        scheduledTo?: string;
        limit: string;
        cursor?: string;
        all: boolean;
      }) => {
        const api = await ctx.client();
        const query = new URLSearchParams();
        if (opts.status) query.set("status", opts.status);
        if (opts.platform) query.set("platform", opts.platform);
        if (opts.from) query.set("from", opts.from);
        if (opts.to) query.set("to", opts.to);
        if (opts.scheduledFrom) query.set("scheduledFrom", opts.scheduledFrom);
        if (opts.scheduledTo) query.set("scheduledTo", opts.scheduledTo);
        query.set("limit", opts.limit);
        await emitPaginated(api, "/v1/posts", "posts", query, opts, (c) => [
          `faden posts list --cursor ${c}`,
          "faden posts list --all",
        ]);
      },
    );

  postsCmd
    .command("edit <postId>")
    .description("Edit a draft or scheduled post (fields left out keep their value)")
    .option("-c, --content <text>", 'new post text, or "-" for stdin and "@file.txt" for a file')
    .option("-p, --platforms <list>", "comma-separated platforms", parsePlatforms)
    .option("--accounts <refs>", "comma-separated account ids or handles: rebuild targets to these accounts", parseCommaList)
    .option("-m, --media <urls>", "comma-separated public media URLs", parseCommaList)
    .option("--at <when>", 'new schedule time, e.g. "2026-07-01T09:00 America/New_York" or ISO 8601')
    .option("--caption <platform=text>", "per-platform caption override (repeatable)", collectCaption, {})
    .option("--config <json>", 'platformConfigurations/accountConfigurations as JSON, or "@file.json" or "-"')
    .addHelpText(
      "after",
      `
Examples:
  faden posts edit pst_abc123 -c "Corrected copy"
  faden posts edit pst_abc123 --at "2026-07-02T18:00 Europe/Berlin"
  faden posts edit pst_abc123 --caption linkedin="Longer version for LinkedIn"`,
    )
    .action(
      async (
        postId: string,
        raw: {
          content?: string;
          platforms?: Platform[];
          accounts?: string[];
          media?: string[];
          at?: string;
          caption: Record<string, string>;
          config?: string;
        },
      ) => {
        const resolved = await resolveContentOptions(raw);
        const api = await ctx.client();
        const body: Record<string, unknown> = {};
        if (resolved.content !== undefined) body.content = resolved.content;
        if (raw.platforms) body.platforms = raw.platforms;
        if (raw.accounts) body.accountIds = raw.accounts;
        if (raw.media) body.mediaUrls = raw.media;
        if (raw.at) {
          const { scheduledFor, timezone } = toIsoUtc(raw.at);
          body.scheduledFor = scheduledFor;
          if (timezone) body.timezone = timezone;
        }
        applyConfigOptions(body, { caption: raw.caption, config: resolved.config });
        if (Object.keys(body).length === 0) {
          throw new CliError(
            "nothing to edit. Pass at least one of -c/-p/--accounts/-m/--at/--caption/--config",
            EXIT.validation,
          );
        }
        emit(await api.patch(`/v1/posts/${ep(postId)}`, body));
        hint(`faden posts get ${postId}`);
      },
    );

  postsCmd
    .command("approve <postId>")
    .description("Approve a draft post: publish now, or schedule it with --at")
    .option("--at <when>", 'publish time, e.g. "2026-07-01T09:00 America/New_York" or ISO 8601')
    .option("--dry-run", "show what would be approved without approving", false)
    .addHelpText(
      "after",
      `
Examples:
  faden posts approve pst_abc123
  faden posts approve pst_abc123 --at "2026-07-01T09:00 America/New_York"
  faden posts approve pst_abc123 --dry-run`,
    )
    .action(async (postId: string, opts: { at?: string; dryRun: boolean }) => {
      const body: Record<string, unknown> = {};
      if (opts.at) body.scheduledFor = toIsoUtc(opts.at).scheduledFor;
      const api = await ctx.client();
      const encodedId = ep(postId);
      if (opts.dryRun) {
        const post = await api.get<{ status: string }>(`/v1/posts/${encodedId}`);
        emit({
          dryRun: true,
          postId,
          currentStatus: post.status,
          wouldApprove: post.status === "draft",
          request: { method: "POST", path: `/v1/posts/${encodedId}/approve`, body },
        });
        return;
      }
      emit(await api.post(`/v1/posts/${encodedId}/approve`, body));
      hint(`faden posts get ${postId}`);
    });

  postsCmd
    .command("cancel <postId>")
    .description(
      "Cancel a scheduled or draft post, or clear a finished one from faden (published posts stay on the platforms)",
    )
    .option("--reflow", "pull later queued posts forward into the vacated queue slot", false)
    .option("--dry-run", "show what would be cancelled without cancelling", false)
    .addHelpText(
      "after",
      `
Examples:
  faden posts cancel pst_abc123
  faden posts cancel pst_abc123 --reflow
  faden posts cancel pst_abc123 --dry-run
  faden posts list --status scheduled | jq -r '.posts[].id'   pick one to cancel
  faden posts cancel pst_failed1      a failed post: removes faden's record only`,
    )
    .action(async (postId: string, opts: { reflow: boolean; dryRun: boolean }) => {
      const api = await ctx.client();
      const encodedId = ep(postId);
      const deletePath = opts.reflow ? `/v1/posts/${encodedId}?reflow=true` : `/v1/posts/${encodedId}`;
      if (opts.dryRun) {
        const post = await api.get<{ status: string }>(`/v1/posts/${encodedId}`);
        const cancels = post.status === "draft" || post.status === "scheduled";
        const clears = post.status === "completed" || post.status === "partial" || post.status === "failed";
        emit({
          dryRun: true,
          postId,
          currentStatus: post.status,
          wouldCancel: cancels,
          wouldClear: clears,
          ...(clears ? { note: "only faden's record is removed; anything published stays on the platforms" } : {}),
          request: { method: "DELETE", path: deletePath },
        });
        return;
      }
      emit(await api.delete(deletePath));
      hint("faden posts list");
    });

  postsCmd
    .command("retry <postId>")
    .description("Re-publish a failed or partial post's failed targets (completed ones are never re-sent)")
    .option("--target <account>", "retry only this account's target (id or handle); repeatable", collectList, [])
    .option("--dry-run", "show which targets would be retried without retrying", false)
    .addHelpText(
      "after",
      `
Examples:
  faden posts retry pst_abc123                       every failed target
  faden posts retry pst_abc123 --target acme-main    just one account
  faden posts retry pst_abc123 --dry-run

Reconnect a revoked account first (faden accounts connect <platform>); the retry refuses it otherwise.`,
    )
    .action(async (postId: string, opts: { target: string[]; dryRun: boolean }) => {
      const api = await ctx.client();
      const encodedId = ep(postId);
      if (opts.dryRun) {
        const post = await api.get<{
          status: string;
          targets: Array<{ accountId: string; handle?: string | null; platform: string; status: string; errorCode?: string | null }>;
        }>(`/v1/posts/${encodedId}`);
        const picked = post.targets.filter(
          (t) =>
            t.status === "failed" &&
            (opts.target.length === 0 || opts.target.includes(t.accountId) || (t.handle != null && opts.target.includes(t.handle))),
        );
        emit({
          dryRun: true,
          postId,
          currentStatus: post.status,
          wouldRetry: picked,
          request: { method: "POST", path: `/v1/posts/${encodedId}/retry`, body: opts.target.length > 0 ? { targets: opts.target } : {} },
        });
        if (picked.length === 0) process.exitCode = EXIT.validation;
        return;
      }
      emit(await api.post(`/v1/posts/${encodedId}/retry`, opts.target.length > 0 ? { targets: opts.target } : {}));
      hint(`faden posts get ${postId}`);
    });

  postsCmd.addCommand(makeAnalyticsCommand(ctx, "analytics"));
  program.addCommand(makeAnalyticsCommand(ctx, "analytics", " (alias for `faden posts analytics`)"), { hidden: true });
}
