import { describe, expect, it } from "vitest";
import { CliError, EXIT } from "./exit.js";
import { toIsoUtc } from "./time.js";

describe("toIsoUtc", () => {
  it("passes through a Z-qualified instant", () => {
    expect(toIsoUtc("2026-07-01T13:00:00Z").scheduledFor).toBe("2026-07-01T13:00:00.000Z");
  });

  it("converts a zoned wall time to UTC (EDT is UTC-4 in July)", () => {
    const { scheduledFor, timezone } = toIsoUtc("2026-07-01T09:00 America/New_York");
    expect(scheduledFor).toBe("2026-07-01T13:00:00.000Z");
    expect(timezone).toBe("America/New_York");
  });

  it("converts a zoned wall time accounting for standard time (EST is UTC-5 in January)", () => {
    expect(toIsoUtc("2026-01-15T09:00 America/New_York").scheduledFor).toBe("2026-01-15T14:00:00.000Z");
  });

  it.each([
    "not-a-date",
    "2026-02-30T09:00Z",
    "2026-02-30T09:00",
    "2026-02-30T09:00 America/New_York",
    "2026-07-01T09:00 Mars/Olympus",
  ])("rejects invalid schedule %s as a validation CliError (exit 3)", (bad) => {
    try {
      toIsoUtc(bad);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).exitCode).toBe(EXIT.validation);
    }
  });
});
