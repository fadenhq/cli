import { Command } from "commander";
import { ApiClient, resolveTimeoutMs } from "./client.js";
import { registerAccountCommands } from "./commands/accounts.js";
import { registerAuthCommands } from "./commands/auth.js";
import { registerBulkCommands } from "./commands/bulk.js";
import { registerKeyCommands } from "./commands/keys.js";
import { registerMediaCommands } from "./commands/media.js";
import { registerPlatformCommands } from "./commands/platforms.js";
import { registerPostCommands } from "./commands/posts.js";
import { registerQueueCommands } from "./commands/queue.js";
import type { CliContext } from "./commands/shared.js";
import { registerWebhookCommands } from "./commands/webhooks.js";
import { loadConfig, type ResolvedConfig } from "./config.js";
import { CliError, EXIT, EXIT_CODE_HELP } from "./exit.js";
import { configureOutput } from "./output.js";

declare const __CLI_VERSION__: string | undefined;

const DEFAULT_VERSION = typeof __CLI_VERSION__ === "string" ? __CLI_VERSION__ : "0.0.0-dev";

interface GlobalOptions {
  output?: string;
  timeout?: number;
  hints: boolean;
}

interface CreateProgramDeps {
  client?: (config?: ResolvedConfig) => Promise<ApiClient>;
  version?: string;
}

/** Build the complete `faden` CLI program. Exported so tests can run commands in-process. */
export function createProgram(deps: CreateProgramDeps = {}): Command {
  const version = deps.version ?? DEFAULT_VERSION;
  const program = new Command();

  program
    .name("faden")
    .description("Unified social-media publishing CLI")
    .version(version)
    .option("--output <format>", "json or text (default: text on a terminal, json when piped)")
    .option("--timeout <ms>", "per-request timeout in milliseconds, or 0 to disable it", (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new CliError(`--timeout must be a non-negative number, got: ${v}`, EXIT.validation);
      return n;
    })
    .option("--no-hints", "suppress the suggested next commands written to stderr")
    .addHelpText(
      "after",
      `
Examples:
  faden login                                        browser login, or --key for CI
  faden posts create -p x,linkedin -c "Shipping today"
  faden posts create -p x -c "…" --dry-run           validate offline, publish nothing
  faden posts list --status scheduled
  faden platforms list                               limits per platform, no API call

Environment:
  FADEN_API_KEY      workspace key; skips the config file entirely
  FADEN_API_URL      API base URL (default https://api.faden.io)
  FADEN_TIMEOUT_MS   default request timeout
  FADEN_NO_HINTS     set to any value to suppress next-command hints

${EXIT_CODE_HELP}

Docs: https://faden.io/docs   MCP server: faden mcp`,
    );

  /** Global flags are resolved once, before any action runs. */
  program.hook("preAction", () => {
    const opts = program.opts<GlobalOptions>();
    configureOutput({ output: opts.output, noHints: !opts.hints });
  });

  const ctx: CliContext = {
    version,
    client:
      deps.client ??
      (async (config?: ResolvedConfig) => {
        const opts = program.opts<GlobalOptions>();
        return new ApiClient(config ?? (await loadConfig()), resolveTimeoutMs(opts.timeout));
      }),
  };

  registerAuthCommands(program, ctx);
  registerAccountCommands(program, ctx);
  registerPostCommands(program, ctx);
  registerMediaCommands(program, ctx);
  registerPlatformCommands(program);
  registerKeyCommands(program, ctx);
  registerWebhookCommands(program, ctx);
  registerQueueCommands(program, ctx);
  registerBulkCommands(program, ctx);

  program
    .command("mcp")
    .description("Run the faden MCP server on stdio (register in an MCP client with FADEN_API_KEY set)")
    .addHelpText(
      "after",
      `
Examples:
  faden mcp                       speaks MCP on stdio; not meant to be run by hand

Register it with an MCP client, e.g.:
  { "mcpServers": { "faden": { "command": "faden", "args": ["mcp"],
      "env": { "FADEN_API_KEY": "fdn_live_…" } } } }`,
    )
    .action(async () => {
      const { runMcpServer } = await import("./mcp.js");
      await runMcpServer(() => ctx.client(), ctx.version);
      // The transport owns the process from here; resolve keeps commander from exiting early.
      await new Promise(() => {});
    });

  return program;
}
