import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { CliError, EXIT } from "./exit.js";
import { resolveInput } from "./input.js";

const origStdin = process.stdin;

afterEach(() => {
  Object.defineProperty(process, "stdin", { value: origStdin, configurable: true });
});

describe("resolveInput", () => {
  it("passes a literal through untouched", async () => {
    expect(await resolveInput("just text")).toBe("just text");
    expect(await resolveInput("me@example.com")).toBe("me@example.com");
  });

  it("reads @path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "faden-input-"));
    const file = join(dir, "post.txt");
    await writeFile(file, "line one\nline two\n");
    expect(await resolveInput(`@${file}`)).toBe("line one\nline two\n");
  });

  it("explains a missing file rather than surfacing a raw ENOENT", async () => {
    await expect(resolveInput("@/definitely/not/here.txt")).rejects.toThrow(/cannot read/);
  });

  it("refuses `-` when stdin is a TTY with EXIT.validation (#212)", async () => {
    Object.defineProperty(process, "stdin", { value: { isTTY: true }, configurable: true });
    await expect(resolveInput("-")).rejects.toThrow(CliError);
    await expect(resolveInput("-")).rejects.toMatchObject({ exitCode: EXIT.validation });
  });

  it("reads multi-chunk UTF-8 split mid-character from stdin on `-` (#212)", async () => {
    const encoded = Buffer.from("hello 🌍\n");
    // "hello " is 6 bytes, so splitting at byte 8 cuts the 4-byte UTF-8 emoji in half.
    const stream = Readable.from([encoded.subarray(0, 8), encoded.subarray(8)]);
    Object.assign(stream, { isTTY: false });
    Object.defineProperty(process, "stdin", { value: stream, configurable: true });
    expect(await resolveInput("-")).toBe("hello 🌍\n");
  });
});
