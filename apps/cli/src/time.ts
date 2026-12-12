/**
 * Convert a human schedule string to an ISO 8601 UTC instant.
 * Accepts:
 *   - a full ISO 8601 string (with offset/Z) — returned as-is in UTC
 *   - "<local-datetime> <IANA timezone>", e.g. "2026-07-01T09:00 America/New_York"
 */
import { isCalendarDate, zonedWallTimeToUtc } from "@fadenhq/shared/time";
import { CliError, EXIT } from "./exit.js";

function parseDate(value: string, original: string): string {
  if (!isCalendarDate(value)) {
    throw new CliError(`invalid schedule date "${original}": not a real calendar date`, EXIT.validation);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new CliError(
      `invalid schedule time "${original}". Use ISO 8601 (e.g. 2026-07-01T09:00Z) or "<local-datetime> <IANA timezone>"`,
      EXIT.validation,
    );
  }
  return parsed.toISOString();
}

export function toIsoUtc(input: string): { scheduledFor: string; timezone?: string } {
  const trimmed = input.trim();

  // Already a fully-qualified instant?
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    return { scheduledFor: parseDate(trimmed, trimmed) };
  }

  const spaceIdx = trimmed.indexOf(" ");
  if (spaceIdx === -1) {
    // Bare local datetime, no zone — interpret in the host's local zone.
    return { scheduledFor: parseDate(trimmed, trimmed) };
  }

  const local = trimmed.slice(0, spaceIdx);
  const timezone = trimmed.slice(spaceIdx + 1).trim();
  if (!isCalendarDate(local)) {
    throw new CliError(`invalid schedule date "${trimmed}": not a real calendar date`, EXIT.validation);
  }
  try {
    return { scheduledFor: zonedWallTimeToUtc(local, timezone), timezone };
  } catch (err) {
    throw new CliError(`invalid schedule time "${trimmed}": ${(err as Error).message}`, EXIT.validation);
  }
}
