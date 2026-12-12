import type { Command } from "commander";
import { DEFAULT_API_URL, loadConfig, saveConfig, type ResolvedConfig } from "../config.js";
import { CliError, EXIT } from "../exit.js";
import { emit, hint } from "../output.js";
import type { CliContext } from "./shared.js";

/** True when there is no human who could complete a browser flow. */
function isNonInteractive(): boolean {
  return !process.stdout.isTTY || Boolean(process.env.CI);
}

/** Never print more of a secret than is needed to tell two keys apart, and never overlapping ends. */
function maskKey(key: string): string {
  if (key.length > 20) return `${key.slice(0, 12)}…${key.slice(-4)}`;
  return `${key.slice(0, Math.min(8, Math.floor(key.length / 2)))}…`;
}

export function registerAuthCommands(program: Command, ctx: CliContext): void {
  program
    .command("login")
    .alias("setup")
    .description("Log in via the browser and mint a workspace API key (or pass --key to store one directly)")
    .option("-u, --url <url>", "API base URL", DEFAULT_API_URL)
    .option("-k, --key <apiKey>", "workspace API key (fdn_live_…), skipping the browser flow")
    .option("--app <url>", "dashboard base URL (for the browser flow)", "https://app.faden.io")
    .addHelpText(
      "after",
      `
Examples:
  faden login                                    opens a browser, mints a key for this machine
  faden login --key fdn_live_xxx                 store an existing key, no browser
  export FADEN_API_KEY=fdn_live_xxx              no login at all; env beats the config file

The browser flow needs an interactive terminal. In CI or an agent sandbox, use --key or
FADEN_API_KEY. Create a key at https://app.faden.io/settings/keys.`,
    )
    .action(async (opts: { url: string; key?: string; app: string }) => {
      let apiKey = opts.key;
      let workspace: string | undefined;
      if (!apiKey) {
        // Failing here in ~0ms beats blocking an agent for the browser flow's five-minute timeout.
        if (isNonInteractive()) {
          throw new CliError(
            "browser login needs an interactive terminal. Use a key instead:\n" +
              "  faden login --key fdn_live_<key>\n" +
              "  export FADEN_API_KEY=fdn_live_<key>\n" +
              "Create a key at https://app.faden.io/settings/keys",
            EXIT.auth,
          );
        }
        const { browserLogin } = await import("../browser-login.js");
        ({ apiKey, workspace } = await browserLogin(opts.app.replace(/\/$/, "")));
      }
      const apiUrl = opts.url.replace(/\/$/, "");
      const path = await saveConfig({ apiUrl, apiKey });
      emit(
        { ok: true, configPath: path, apiUrl, workspace: workspace ?? null },
        (d) => `Logged in${d.workspace ? ` to workspace "${d.workspace}"` : ""}. Credentials saved to ${d.configPath}`,
      );
      hint("faden whoami", "faden accounts list");
    });

  program
    .command("whoami")
    .description("Show the active credentials and workspace, verifying them against the API")
    .addHelpText(
      "after",
      `
Examples:
  faden whoami                    exits 2 when not authenticated
  faden whoami --output json | jq -r .workspace.id`,
    )
    .action(async () => {
      const config: ResolvedConfig = await loadConfig();
      const api = await ctx.client(config);
      // /v1/whoami, not /v1/me: the CLI authenticates with a workspace API key, which carries no
      // user identity — /v1/me is the dashboard's session-only bootstrap and rejects keys.
      const me = await api.get<{ workspace?: { id: string; name: string; plan: string } }>("/v1/whoami");
      emit(
        { apiUrl: config.apiUrl, keySource: config.source, apiKey: maskKey(config.apiKey), ...me },
        (d: { apiUrl: string; keySource: string; apiKey: string; workspace?: { id: string; name: string; plan: string } }) =>
          [
            `key        ${d.apiKey} (from ${d.keySource === "env" ? "FADEN_API_KEY" : "config file"})`,
            `api        ${d.apiUrl}`,
            ...(d.workspace
              ? [`workspace  ${d.workspace.name} (${d.workspace.id})`, `plan       ${d.workspace.plan}`]
              : []),
          ].join("\n"),
      );
    });
}
