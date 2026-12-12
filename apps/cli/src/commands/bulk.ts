import type { Command } from "commander";
import { resolveInput } from "../input.js";
import { emit, hint } from "../output.js";
import type { CliContext } from "./shared.js";

/**
 * Count logical CSV rows respecting RFC 4180 quoted fields so a multi-line caption inside `"..."`
 * counts as one row rather than several.
 */
export function summarizeCsv(csv: string): { header: string | null; rowCount: number } {
  const rows: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]!;
    if (ch === '"') {
      if (inQuotes && csv[i + 1] === '"') {
        current += '""';
        i++;
      } else {
        inQuotes = !inQuotes;
        current += ch;
      }
    } else if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      if (current.trim().length > 0) rows.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) rows.push(current);
  return {
    header: rows[0] ?? null,
    rowCount: Math.max(rows.length - 1, 0),
  };
}

export function registerBulkCommands(program: Command, ctx: CliContext): void {
  program
    .command("usage")
    .description("Workspace consumption against the plan's quotas")
    .addHelpText("after", "\nExamples:\n  faden usage\n  faden usage --output json | jq .posts")
    .action(async () => {
      const api = await ctx.client();
      emit(await api.get("/v1/usage"));
    });

  const bulk = program.command("bulk").description("Bulk operations");

  bulk
    .command("import <file>")
    .description('Import a CSV of posts (validated as a batch, so any bad row rejects all). "-" reads stdin')
    .option("--dry-run", "print the parsed CSV without creating anything", false)
    .option("--idempotency-key <key>", "retrying with the same key returns the first import's posts instead of importing again")
    .addHelpText(
      "after",
      `
Columns (header row, any order): content, platforms, accounts, mediaUrls, scheduledFor, timezone, draft, queue
  platforms   x;linkedin            every name must be valid, or the row is rejected
  accounts    acme-main;acc_123     account handles or ids, to target one of several on a platform
  draft       true                  store as a draft (counts toward quota only when approved)
  queue       true                  take the next free queue slot (rows fill consecutive slots)
Lists use ; or | separators.

Examples:
  faden bulk import posts.csv
  cat posts.csv | faden bulk import -
  faden bulk import posts.csv --dry-run
  faden bulk import posts.csv --idempotency-key launch-week   safe to retry after a timeout

Any invalid row rejects the whole batch, so an import is all-or-nothing.`,
    )
    .action(async (file: string, opts: { dryRun: boolean; idempotencyKey?: string }) => {
      const csv = await resolveInput(file === "-" ? "-" : `@${file}`);
      if (opts.dryRun) {
        const { header, rowCount } = summarizeCsv(csv);
        emit({
          dryRun: true,
          rowCount,
          header,
          request: { method: "POST", path: "/v1/posts/bulk", contentType: "text/csv" },
        });
        return;
      }
      const api = await ctx.client();
      emit(
        await api.postRaw("/v1/posts/bulk", csv, {
          contentType: "text/csv",
          headers: opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : undefined,
        }),
      );
      hint("faden posts list");
    });
}
