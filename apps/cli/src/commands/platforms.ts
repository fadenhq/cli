import { isPlatform, PLATFORMS, type Platform } from "@fadenhq/shared/platforms";
import type { Command } from "commander";
import { CliError, EXIT } from "../exit.js";
import { resolveInput } from "../input.js";
import { emit, formatTable, hint } from "../output.js";
import { buildDestinationConfig, formatPreflight, listPlatformConstraints, preflight } from "../preflight.js";
import { parseCommaList, parsePlatforms } from "./shared.js";

export function registerPlatformCommands(program: Command): void {
  const platformsCmd = program.command("platforms").description("Per-platform limits (offline, no API call)");

  platformsCmd
    .command("list")
    .description("Character limits, media counts and accepted types for every platform")
    .option("-p, --platform <platform>", "only this platform")
    .addHelpText(
      "after",
      `
Examples:
  faden platforms list                    size content before posting, not after a 422
  faden platforms list -p x
  faden platforms list --output json | jq '.[] | {platform, maxContentLength}'`,
    )
    .action((opts: { platform?: string }) => {
      if (opts.platform && !isPlatform(opts.platform)) {
        throw new CliError(`unknown platform: ${opts.platform}. Valid: ${PLATFORMS.join(", ")}`, EXIT.validation);
      }
      const rows = listPlatformConstraints(opts.platform as Platform | undefined);
      emit(rows, (d) =>
        formatTable(
          ["platform", "maxChars", "maxMedia", "images", "video", "mediaRequired"],
          d.map((r) => [
            r.platform,
            String(r.maxContentLength),
            String(r.maxMediaCount),
            r.allowsImages ? "yes" : "no",
            r.allowsVideo ? "yes" : "no",
            r.requiresMedia ? "yes" : "no",
          ]),
        ),
      );
    });

  program
    .command("validate")
    .description("Check content against each platform's limits offline, with no API call and no credentials")
    .requiredOption("-p, --platforms <list>", "comma-separated platforms", parsePlatforms)
    .option("-c, --content <text>", 'post text, or "-" for stdin and "@file.txt" for a file', "")
    .option("-m, --media <urls>", "comma-separated public media URLs", parseCommaList)
    .option("--board <boardId>", "Pinterest destination board")
    .option("--location <locationId>", "Google Business destination location")
    .addHelpText(
      "after",
      `
Examples:
  faden validate -p x,linkedin -c "Draft copy"
  cat draft.md | faden validate -p x -c -
  faden validate -p pinterest -c "Pin" -m https://cdn.example/a.jpg --board b_1

Exits 3 when any platform rejects the content, so it can gate a pipeline.`,
    )
    .action(
      async (opts: { platforms: Platform[]; content: string; media?: string[]; board?: string; location?: string }) => {
        const content = await resolveInput(opts.content);
        const result = preflight(
          opts.platforms,
          content,
          opts.media ?? [],
          buildDestinationConfig({ boardId: opts.board, locationId: opts.location }),
        );
        emit(result, formatPreflight);
        if (!result.ok) process.exitCode = EXIT.validation;
        else hint(`faden posts create -p ${opts.platforms.join(",")} -c "…"`);
      },
    );
}
