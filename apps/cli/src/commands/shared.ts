import { isPlatform, PLATFORMS, type Platform } from "@fadenhq/shared/platforms";
import type { ApiClient } from "../client.js";
import type { ResolvedConfig } from "../config.js";
import { CliError, EXIT } from "../exit.js";
import { emit, hint } from "../output.js";

export interface CliContext {
  client: (config?: ResolvedConfig) => Promise<ApiClient>;
  version: string;
}

/** Encode a single URL path segment so ids/handles with special characters cannot alter routing. */
export function ep(segment: string): string {
  return encodeURIComponent(segment);
}

/** Split a comma-separated option value into a trimmed, non-empty list. */
export function parseCommaList(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parsePlatforms(value: string): Platform[] {
  const list = parseCommaList(value);
  const bad = list.filter((p) => !isPlatform(p));
  if (bad.length > 0) {
    throw new CliError(`unknown platform(s): ${bad.join(", ")}. Valid: ${PLATFORMS.join(", ")}`, EXIT.validation);
  }
  return list as Platform[];
}

/** Commander collector for a repeatable option. */
export function collectList(value: string, prev: string[]): string[] {
  return [...prev, value];
}

/** Shared cursor pagination for list commands: one page + next-page hints, or `--all` to drain. */
export async function emitPaginated(
  api: ApiClient,
  path: string,
  itemKey: string,
  query: URLSearchParams,
  opts: { cursor?: string; all: boolean },
  nextHints: (nextCursor: string) => string[],
): Promise<void> {
  if (!opts.all) {
    if (opts.cursor) query.set("cursor", opts.cursor);
    const res = await api.get<{ nextCursor: string | null }>(`${path}?${query.toString()}`);
    emit(res);
    if (res.nextCursor) hint(...nextHints(res.nextCursor));
    return;
  }
  const items: unknown[] = [];
  let cursor = opts.cursor;
  do {
    if (cursor) query.set("cursor", cursor);
    const page = await api.get<Record<string, unknown> & { nextCursor: string | null }>(`${path}?${query.toString()}`);
    items.push(...((page[itemKey] as unknown[]) ?? []));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  emit({ [itemKey]: items, nextCursor: null });
}

/** Shared `--dry-run` envelope for `DELETE` commands; sets exit 4 when the target isn't found. */
export function emitDeleteDryRun(idKey: string, id: string, itemKey: string, target: unknown, path: string): void {
  emit({
    dryRun: true,
    [idKey]: id,
    found: Boolean(target),
    [itemKey]: target ?? null,
    request: { method: "DELETE", path },
  });
  if (!target) process.exitCode = EXIT.notFound;
}

/** Non-interactive callers are never blocked; humans at a terminal confirm irreversible deletes. */
export function requireTtyConfirmation(yes: boolean, warning: string, rerunCmd: string): void {
  if (!yes && process.stdout.isTTY) {
    throw new CliError(`${warning}. Re-run with --yes to confirm:\n  ${rerunCmd}`, EXIT.validation);
  }
}
