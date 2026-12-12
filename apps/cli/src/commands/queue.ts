import type { Command } from "commander";
import { CliError, EXIT } from "../exit.js";
import { emit, hint } from "../output.js";
import type { CliContext } from "./shared.js";

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** Parse a repeatable "--slot mon@09:00" into { weekday, time }. */
function collectSlot(value: string, slots: { weekday: number; time: string }[]) {
  const [day, time] = value.split("@");
  const weekday = WEEKDAYS.indexOf((day ?? "").toLowerCase());
  if (weekday === -1 || !time || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new CliError(`invalid slot "${value}". Expected <day>@<HH:MM>, e.g. mon@09:00`, EXIT.validation);
  }
  slots.push({ weekday, time });
  return slots;
}

export function registerQueueCommands(program: Command, ctx: CliContext): void {
  const queueCmd = program.command("queue").description("Recurring posting-queue slots (post --queue fills them)");

  queueCmd
    .command("list")
    .description("Show the queue slots and the next free slot")
    .addHelpText("after", '\nExamples:\n  faden queue list\n  faden posts create -p x -c "…" --queue')
    .action(async () => {
      const api = await ctx.client();
      emit(await api.get("/v1/queue"));
      hint("faden queue set -z Europe/Berlin -s mon@09:00");
    });

  queueCmd
    .command("set")
    .description("Replace ALL queue slots with the ones given")
    .requiredOption("-z, --timezone <tz>", "IANA timezone the slot times are in")
    .requiredOption("-s, --slot <day@HH:MM>", "recurring weekly slot (repeatable)", collectSlot, [])
    .option("--dry-run", "print the replacement without applying it", false)
    .addHelpText(
      "after",
      `
Examples:
  faden queue set -z Europe/Berlin -s mon@09:00 -s thu@17:30
  faden queue set -z UTC -s mon@09:00 --dry-run

This REPLACES every existing slot, so run faden queue list first, or --dry-run.`,
    )
    .action(async (opts: { timezone: string; slot: { weekday: number; time: string }[]; dryRun: boolean }) => {
      const body = { timezone: opts.timezone, slots: opts.slot };
      const api = await ctx.client();
      if (opts.dryRun) {
        const current = await api.get<{ slots: unknown[] }>("/v1/queue");
        emit({
          dryRun: true,
          currentSlots: current.slots,
          replacementSlots: opts.slot,
          request: { method: "PUT", path: "/v1/queue", body },
        });
        return;
      }
      emit(await api.put("/v1/queue", body));
      hint("faden queue list");
    });
}
