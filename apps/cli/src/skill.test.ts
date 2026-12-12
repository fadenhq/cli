import { readFileSync } from "node:fs";
import { ERROR_CODES } from "@fadenhq/shared/types";
import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import { TOOLS } from "./mcp.js";
import { createProgram } from "./program.js";

/**
 * The skill (`plugin/skills/faden/SKILL.md`) is documentation an agent executes, so a command
 * renamed here becomes a wrong instruction shipped to every install — and unlike a README,
 * nobody re-reads it. These tests fail the build instead: whatever the skill tells an agent to
 * run has to exist.
 *
 * Installed copies go stale independently of this (`npx skills add` copies the file, `npx skills
 * update` refreshes it) — that half is the user's. This half is ours: what we publish is true.
 */

// Same relative layout in this monorepo and in the public fadenhq/cli mirror.
const SKILL = readFileSync(new URL("../../../plugin/skills/faden/SKILL.md", import.meta.url), "utf8");

/** Command paths the skill tells an agent to run, e.g. "posts create" from `npx @fadenhq/cli posts create -p …`. */
function referencedCommands(): string[] {
  const found = new Set<string>();
  for (const match of SKILL.matchAll(/npx @fadenhq\/cli ((?:[a-z][a-z-]*\s+){0,1}[a-z][a-z-]*)/g)) {
    found.add(match[1]!.trim().split(/\s+/).slice(0, 2).join(" "));
  }
  return [...found];
}

/**
 * Every snake_case identifier the skill mentions. The skill talks about two kinds — MCP tools it
 * tells the agent to call, and `error_code` values it tells the agent to react to — so the
 * assertion is that each one is *one of those*, checked against the registry and the shared enum.
 * An identifier that is neither is either a typo or something renamed out from under the skill.
 */
function referencedIdentifiers(): string[] {
  return [...new Set([...SKILL.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)].map((m) => m[0]))];
}

/** Subcommand names and aliases registered on a commander parent node, walked in-process. */
function listedCommands(program: Command, parent: string[]): string[] {
  let node: Command | undefined = program;
  for (const segment of parent) {
    node = node.commands.find((c) => c.name() === segment || c.aliases().includes(segment));
    if (!node) return [];
  }
  return node.commands.flatMap((c) => [c.name(), ...c.aliases()]);
}

describe("the plugin ships as a version of the CLI", () => {
  // The plugin is how Claude Code installs the MCP server, which *is* the CLI — so a plugin
  // version that lags the release it carries is a version number that means nothing. Claude
  // Code shows it in `/plugin`, making it the only version a user of the plugin can see.
  it("declares the same version and license as the package it runs, with valid MCP/marketplace manifests (#212)", () => {
    const read = <T,>(path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as T;
    const pkg = read<{ version: string; license: string }>("../package.json");
    const plugin = read<{ version: string; license: string }>("../../../plugin/.claude-plugin/plugin.json");
    expect(plugin.version).toBe(pkg.version);
    expect(plugin.license).toBe(pkg.license);

    const mcpJson = read<{ mcpServers: Record<string, { command: string; args: string[] }> }>("../../../plugin/.mcp.json");
    expect(mcpJson.mcpServers.faden).toBeDefined();
    expect(mcpJson.mcpServers.faden!.args).toContain("mcp");

    const marketplace = read<{ plugins: Array<{ name: string }> }>("../../../.claude-plugin/marketplace.json");
    expect(marketplace.plugins.some((p) => p.name === "faden")).toBe(true);
  });
});

describe("the faden skill stays true to the CLI", () => {
  // A regex that quietly stopped matching would make every assertion below vacuous.
  it("extracts what it claims to (guards the guards)", () => {
    expect(referencedCommands()).toContain("posts create");
    expect(referencedCommands()).toContain("platforms list");
    expect(referencedIdentifiers()).toContain("create_post");
    expect(referencedIdentifiers()).toContain("content_too_long");
  });

  it("names only MCP tools that exist, or error codes that do", () => {
    const known = new Set<string>([
      ...TOOLS.map((t) => t.name),
      ...ERROR_CODES,
      // Validation-issue codes (packages/shared validate.ts) and prose the pattern also catches.
      "content_too_long",
      "too_many_media",
      "media_required",
      "media_unsupported",
      "media_too_large",
      "media_too_long",
      "board_required",
      "location_required",
      "validation_failed",
      "account_not_connected",
      "drafts_only", // API 403 for a key in a drafts-only workspace (#164)
      "account_reconnect_required", // pre-flight issue for a grant missing media scopes (#157)
      "media_in_use", // API 409 from DELETE /v1/media/:id
      "google_business",
      "fdn_live_",
    ]);
    expect(referencedIdentifiers().filter((name) => !known.has(name))).toEqual([]);
  });

  it("runs only commands the CLI actually has", () => {
    const program = createProgram();
    const missing: string[] = [];
    const groups = new Map<string, string[]>();
    for (const command of referencedCommands()) {
      const words = command.split(" ");
      const parent = words.slice(0, -1).join(" ");
      groups.set(parent, [...(groups.get(parent) ?? []), words[words.length - 1]!]);
    }
    for (const [parent, children] of groups) {
      const listed = new Set(listedCommands(program, parent === "" ? [] : parent.split(" ")));
      missing.push(...children.filter((c) => !listed.has(c)).map((c) => `${parent} ${c}`.trim()));
    }
    expect(missing).toEqual([]);
  });
});
