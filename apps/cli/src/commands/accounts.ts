import { CREDENTIAL_CONNECT_PLATFORMS, isPlatform, PLATFORMS } from "@fadenhq/shared/platforms";
import type { Command } from "commander";
import { disconnectAccount } from "../accounts.js";
import { CliError, EXIT } from "../exit.js";
import { emit, hint } from "../output.js";
import { type CliContext, ep } from "./shared.js";

export function registerAccountCommands(program: Command, ctx: CliContext): void {
  const accounts = program.command("accounts").description("Manage connected social accounts");

  accounts
    .command("connect <platform>")
    .description("Connect a social account (returns an OAuth URL to open, except Bluesky, which uses an app password)")
    .option("--identifier <identifier>", "account handle/email (credential platforms, e.g. bluesky)")
    .option("--app-password <password>", "app password from the platform's settings (credential platforms)")
    .addHelpText(
      "after",
      `
Examples:
  faden accounts connect x                       prints an authUrl to open in a browser
  faden accounts connect bluesky --identifier you.bsky.social --app-password xxxx-xxxx-xxxx-xxxx`,
    )
    .action(async (platform: string, opts: { identifier?: string; appPassword?: string }) => {
      if (!isPlatform(platform)) {
        throw new CliError(`unknown platform: ${platform}. Valid: ${PLATFORMS.join(", ")}`, EXIT.validation);
      }
      const api = await ctx.client();

      if ((CREDENTIAL_CONNECT_PLATFORMS as readonly string[]).includes(platform)) {
        if (!opts.identifier || !opts.appPassword) {
          throw new CliError(
            `${platform} connects with an app password, not OAuth:\n` +
              `  faden accounts connect ${platform} --identifier you.bsky.social --app-password xxxx-xxxx-xxxx-xxxx\n` +
              `Create one at bsky.app → Settings → Privacy and Security → App Passwords.`,
            EXIT.validation,
          );
        }
        const res = await api.post<{ accounts: string[] }>(`/v1/accounts/${ep(platform)}/connect`, {
          identifier: opts.identifier,
          appPassword: opts.appPassword,
        });
        emit(res, (d: { accounts: string[] }) => `Connected: ${d.accounts.join(", ")}`);
        hint("faden accounts list");
        return;
      }

      // No returnTo: the API then shows a confirmation page naming the workspace after consent.
      // (returnTo binds the flow to the browser that called connect, which a CLI is not.)
      const res = await api.post<{ authUrl: string }>(`/v1/accounts/${ep(platform)}/connect`);
      emit(res, (d: { authUrl: string }) => `Open this URL in your browser to authorize:\n\n${d.authUrl}`);
      hint("faden accounts list   # once the browser flow completes");
    });

  accounts
    .command("list")
    .description("List connected accounts (id, handle, displayName, status)")
    .addHelpText(
      "after",
      `
Examples:
  faden accounts list
  faden accounts list | jq -r '.[] | select(.platform=="x") | .id'`,
    )
    .action(async () => {
      const api = await ctx.client();
      const res = await api.get<{ accounts: unknown[] }>("/v1/accounts");
      emit(res.accounts);
      hint('faden posts create -p x -c "…"', "faden accounts rename <accountId> <handle>");
    });

  accounts
    .command("rename <accountId> <handle>")
    .description("Set an account's handle, the slug that targets it in --accounts (lowercase letters, digits, hyphens)")
    .addHelpText(
      "after",
      `
Examples:
  faden accounts rename acc_123 main-brand
  faden posts create -p x --accounts main-brand -c "targeted at one account"`,
    )
    .action(async (accountId: string, handle: string) => {
      const api = await ctx.client();
      emit(await api.patch(`/v1/accounts/${ep(accountId)}`, { handle }));
    });

  accounts
    .command("disconnect <account>")
    .description("Disconnect an account by id or handle: revokes the grant, deletes its stored tokens, fails its pending posts")
    .option("--dry-run", "show which account would be disconnected without disconnecting it", false)
    .addHelpText(
      "after",
      `
Examples:
  faden accounts disconnect main-brand --dry-run
  faden accounts disconnect acc_123

The account stays listed as "disconnected" and stops counting toward the plan's account limit.
Connecting it again later reactivates it.`,
    )
    .action(async (ref: string, opts: { dryRun: boolean }) => {
      const api = await ctx.client();
      const outcome = await disconnectAccount(api, ref, opts.dryRun);
      if (outcome.dryRun) {
        emit(outcome.plan);
        return;
      }
      emit(outcome.result);
      hint("faden accounts list");
    });

  accounts
    .command("boards <accountId>")
    .description("List an account's publish destinations (Pinterest boards via --board, Google Business locations via --location)")
    .addHelpText(
      "after",
      `
Examples:
  faden accounts boards acc_123
  faden posts create -p pinterest -c "Pin it" -m https://cdn.example/a.jpg --board <boardId>`,
    )
    .action(async (accountId: string) => {
      const api = await ctx.client();
      const res = await api.get<{ boards: unknown[] }>(`/v1/accounts/${ep(accountId)}/boards`);
      emit(res.boards);
    });
}
