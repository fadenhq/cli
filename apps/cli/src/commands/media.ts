import type { Command } from "commander";
import { findMediaById, uploadMedia } from "../media.js";
import { emit, hint } from "../output.js";
import { type CliContext, emitDeleteDryRun, emitPaginated, ep, requireTtyConfirmation } from "./shared.js";

export function registerMediaCommands(program: Command, ctx: CliContext): void {
  const media = program.command("media").description("Upload, list and delete post media");

  media
    .command("upload <file>")
    .description("Upload a local file and print the publicUrl to pass to --media")
    .option("--mime-type <type>", "override the extension-based MIME type guess")
    .addHelpText(
      "after",
      `
Examples:
  faden media upload ./shot.png
  faden posts create -p x -c "look" -m "$(faden media upload ./shot.png --output json | jq -r .publicUrl)"`,
    )
    .action(async (file: string, opts: { mimeType?: string }) => {
      const api = await ctx.client();
      const uploaded = await uploadMedia(api, file, opts.mimeType);
      emit(uploaded, (d: { publicUrl: string }) => d.publicUrl);
      hint(`faden posts create -p x -c "…" -m ${uploaded.publicUrl}`);
    });

  media
    .command("list")
    .description("List uploaded media, newest first, with the posts using each and its size")
    .option("--limit <n>", "page size (max 100)", "20")
    .option("--cursor <cursor>", "pagination cursor from the previous page")
    .option("--all", "follow the cursor and return every upload", false)
    .addHelpText(
      "after",
      `
Examples:
  faden media list
  faden media list --all --output json | jq '[.media[] | select(.posts == [])]'   unused uploads`,
    )
    .action(async (opts: { limit: string; cursor?: string; all: boolean }) => {
      const api = await ctx.client();
      const query = new URLSearchParams({ limit: opts.limit });
      await emitPaginated(api, "/v1/media", "media", query, opts, (c) => [
        `faden media list --cursor ${c}`,
        "faden media list --all",
      ]);
    });

  media
    .command("rm <mediaId>")
    .description("Delete an upload and free its storage. Refused while a draft/scheduled post uses it")
    .option("--dry-run", "show the upload and the posts using it without deleting", false)
    .option("-y, --yes", "delete without the interactive confirmation", false)
    .addHelpText(
      "after",
      `
Examples:
  faden media rm med_123 --dry-run
  faden media rm med_123 --yes      required when stdout is a terminal`,
    )
    .action(async (mediaId: string, opts: { dryRun: boolean; yes: boolean }) => {
      const api = await ctx.client();
      const encodedId = ep(mediaId);
      if (opts.dryRun) {
        const target = await findMediaById(api, mediaId);
        emitDeleteDryRun("mediaId", mediaId, "media", target, `/v1/media/${encodedId}`);
        return;
      }
      requireTtyConfirmation(
        opts.yes,
        "deleting media is irreversible and its public URL stops working",
        `faden media rm ${mediaId} --yes`,
      );
      emit(await api.delete(`/v1/media/${encodedId}`));
      hint("faden media list");
    });
}
