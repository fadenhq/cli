import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError, EXIT } from "./exit.js";

export interface CliConfig {
  apiUrl: string;
  apiKey: string;
}

export function configPath(): string {
  const base = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "faden", "config.json");
}

export const DEFAULT_API_URL = "https://api.faden.io";

/** Where the active credentials came from — reported by `faden whoami`. */
type ConfigSource = "env" | "file";

export interface ResolvedConfig extends CliConfig {
  source: ConfigSource;
}

/**
 * Resolve credentials: `FADEN_API_KEY` / `FADEN_API_URL` env vars win (the natural fit for MCP
 * client configs and CI), falling back to the config file written by `faden login`.
 */
export async function loadConfig(): Promise<ResolvedConfig> {
  const envUrl = process.env.FADEN_API_URL ? process.env.FADEN_API_URL.replace(/\/+$/, "") : undefined;
  if (process.env.FADEN_API_KEY) {
    return {
      apiKey: process.env.FADEN_API_KEY,
      apiUrl: envUrl ?? DEFAULT_API_URL,
      source: "env",
    };
  }
  const path = configPath();
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new CliError(
        "not logged in. Run `faden login`, or set FADEN_API_KEY for a non-interactive environment",
        EXIT.auth,
      );
    }
    throw new CliError(`cannot read config ${path}: ${(err as Error).message}`, EXIT.auth);
  }
  let parsed: Partial<CliConfig>;
  try {
    parsed = JSON.parse(raw) as Partial<CliConfig>;
  } catch {
    throw new CliError(`corrupt config file at ${path}: invalid JSON. Re-run \`faden login\``, EXIT.auth);
  }
  if (!parsed || typeof parsed.apiKey !== "string" || !parsed.apiKey) {
    throw new CliError(`invalid config file at ${path}: missing apiKey. Re-run \`faden login\``, EXIT.auth);
  }
  const fileUrl =
    typeof parsed.apiUrl === "string" && parsed.apiUrl ? parsed.apiUrl.replace(/\/+$/, "") : DEFAULT_API_URL;
  return {
    apiKey: parsed.apiKey,
    apiUrl: envUrl ?? fileUrl,
    source: "file",
  };
}

export async function saveConfig(config: CliConfig): Promise<string> {
  const path = configPath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(config, null, 2), { mode: 0o600 });
  return path;
}
