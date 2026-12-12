import type { ApiClient } from "./client.js";
import { CliError, EXIT } from "./exit.js";

/** Account lookups shared by `faden accounts …` commands and MCP tools. */

interface AccountRow {
  id: string;
  handle: string | null;
  platform: string;
  status: string;
}

/** Find an account by its id or its workspace-unique handle. */
export function findAccount<T extends AccountRow>(accounts: T[], ref: string): T | undefined {
  return accounts.find((a) => a.id === ref) ?? accounts.find((a) => a.handle === ref);
}

/** What `faden accounts disconnect --dry-run` reports: the account and the request it would send. */
export function disconnectPlan(account: AccountRow) {
  return {
    dryRun: true as const,
    account,
    wouldDisconnect: account.status !== "disconnected",
    request: { method: "DELETE" as const, path: `/v1/accounts/${encodeURIComponent(account.id)}` },
  };
}

/** Look up an account by id or handle, throwing a 404-classed CliError if not found. */
async function resolveAccount<T extends AccountRow = AccountRow>(api: ApiClient, ref: string): Promise<T> {
  const { accounts } = await api.get<{ accounts: T[] }>("/v1/accounts");
  const account = findAccount(accounts, ref);
  if (!account) {
    throw new CliError(`no account matches "${ref}". Run \`faden accounts list\` to see ids and handles.`, EXIT.notFound);
  }
  return account;
}

/**
 * Shared disconnect flow for CLI `accounts disconnect` and MCP `disconnect_account`.
 * With `dryRun: true`, resolves the account and returns the planned DELETE without mutating.
 */
export async function disconnectAccount(api: ApiClient, ref: string, dryRun: boolean) {
  const account = await resolveAccount(api, ref);
  if (dryRun) return { dryRun: true as const, plan: disconnectPlan(account) };
  const result = await api.delete<{ id: string; status: string }>(`/v1/accounts/${encodeURIComponent(account.id)}`);
  return { dryRun: false as const, account, result };
}
