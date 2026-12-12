import type { Command } from "commander";
import { emit, hint } from "../output.js";
import { type CliContext, emitDeleteDryRun, ep, requireTtyConfirmation } from "./shared.js";

export function registerKeyCommands(program: Command, ctx: CliContext): void {
  const keys = program.command("keys").description("Manage workspace API keys");

  keys
    .command("list")
    .description("List keys (prefix and last use only, never the secrets)")
    .addHelpText("after", "\nExamples:\n  faden keys list\n  faden keys list --output json | jq -r '.[].id'")
    .action(async () => {
      const api = await ctx.client();
      const res = await api.get<{ keys: unknown[] }>("/v1/keys");
      emit(res.keys);
    });

  keys
    .command("create <name>")
    .description("Mint a named key. The secret is printed once, so store it now")
    .addHelpText(
      "after",
      `
Examples:
  faden keys create ci-runner
  export FADEN_API_KEY=$(faden keys create ci-runner --output json | jq -r .key)`,
    )
    .action(async (name: string) => {
      const api = await ctx.client();
      emit(await api.post("/v1/keys", { name }));
      hint("faden keys list");
    });

  keys
    .command("revoke <keyId>")
    .description("Revoke a key (the last active key is protected, so create a replacement first)")
    .option("--dry-run", "show which key would be revoked without revoking it", false)
    .option("-y, --yes", "revoke without the interactive confirmation", false)
    .addHelpText(
      "after",
      `
Examples:
  faden keys revoke key_123 --dry-run
  faden keys revoke key_123 --yes      required when stdout is a terminal`,
    )
    .action(async (keyId: string, opts: { dryRun: boolean; yes: boolean }) => {
      const api = await ctx.client();
      const encodedId = ep(keyId);
      if (opts.dryRun) {
        const res = await api.get<{ keys: Array<{ id: string }> }>("/v1/keys");
        emitDeleteDryRun("keyId", keyId, "key", res.keys.find((k) => k.id === keyId), `/v1/keys/${encodedId}`);
        return;
      }
      requireTtyConfirmation(opts.yes, "revoking a key is irreversible", `faden keys revoke ${keyId} --yes`);
      emit(await api.delete(`/v1/keys/${encodedId}`));
      hint("faden keys list");
    });
}
