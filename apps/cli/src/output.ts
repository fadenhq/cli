import { CliError, EXIT } from "./exit.js";

type OutputFormat = "json" | "text";

let format: OutputFormat = "json";
let hintsEnabled = true;

/**
 * Resolve the output format once, at startup. Text is only ever the default for a human at a
 * terminal; anything piped or redirected gets JSON, so `faden … | jq` works without a flag.
 */
export function configureOutput(opts: { output?: string; noHints?: boolean }): void {
  if (opts.output !== undefined) {
    if (opts.output !== "json" && opts.output !== "text") {
      throw new CliError(`--output must be json or text, got: ${opts.output}`, EXIT.validation);
    }
    format = opts.output;
  } else {
    format = process.stdout.isTTY ? "text" : "json";
  }
  hintsEnabled = !opts.noHints && !process.env.FADEN_NO_HINTS;
}

export function outputFormat(): OutputFormat {
  return format;
}

/**
 * Print a result. `text` renders the human view when one is supplied and the format asks for it;
 * everything else falls back to JSON, so no command can leave an agent with unparseable output.
 */
export function emit<T>(data: T, text?: (data: T) => string): void {
  if (format === "text" && text) {
    console.log(text(data));
    return;
  }
  console.log(JSON.stringify(data, null, 2));
}

/**
 * Suggested follow-up commands. Written to **stderr** on purpose: stdout stays a clean JSON
 * document that can be piped, while the nudge still reaches an agent reading combined output.
 */
export function hint(...commands: string[]): void {
  if (!hintsEnabled || commands.length === 0) return;
  console.error(`next: ${commands.join("\n      ")}`);
}

/** Column-aligned ASCII table for `--output text` views. */
export function formatTable(header: string[], rows: string[][]): string {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  return [header, ...rows]
    .map((line) => header.map((_, i) => (line[i] ?? "").padEnd(widths[i]!)).join("  ").trimEnd())
    .join("\n");
}
