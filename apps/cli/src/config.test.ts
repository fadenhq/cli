import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, saveConfig } from "./config.js";
import { CliError, EXIT } from "./exit.js";

const savedEnv = {
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  FADEN_API_KEY: process.env.FADEN_API_KEY,
  FADEN_API_URL: process.env.FADEN_API_URL,
};

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("loadConfig", () => {
  it("honors FADEN_API_URL override even when credentials come from the config file", async () => {
    process.env.XDG_CONFIG_HOME = await mkdtemp(join(tmpdir(), "faden-cfg-"));
    delete process.env.FADEN_API_KEY;
    delete process.env.FADEN_API_URL;

    await saveConfig({ apiUrl: "https://api.faden.io", apiKey: "fdn_live_file" });
    process.env.FADEN_API_URL = "http://127.0.0.1:8787/";

    const cfg = await loadConfig();
    expect(cfg).toEqual({
      apiKey: "fdn_live_file",
      apiUrl: "http://127.0.0.1:8787",
      source: "file",
    });
  });

  it("distinguishes missing config (not logged in) from corrupt JSON", async () => {
    const home = await mkdtemp(join(tmpdir(), "faden-cfg-"));
    process.env.XDG_CONFIG_HOME = home;
    delete process.env.FADEN_API_KEY;
    delete process.env.FADEN_API_URL;

    await expect(loadConfig()).rejects.toMatchObject({
      exitCode: EXIT.auth,
      message: expect.stringContaining("not logged in"),
    });

    await mkdir(join(home, "faden"), { recursive: true });
    await writeFile(join(home, "faden", "config.json"), "{not-json", "utf8");
    await expect(loadConfig()).rejects.toThrow(CliError);
    await expect(loadConfig()).rejects.toMatchObject({
      exitCode: EXIT.auth,
      message: expect.stringContaining("corrupt config file"),
    });

    await writeFile(join(home, "faden", "config.json"), JSON.stringify({ apiUrl: "https://api.faden.io" }), "utf8");
    await expect(loadConfig()).rejects.toMatchObject({
      exitCode: EXIT.auth,
      message: expect.stringContaining("missing apiKey"),
    });
  });

  it("reads FADEN_API_KEY from env with DEFAULT_API_URL and strips trailing slashes (#212)", async () => {
    process.env.FADEN_API_KEY = "fdn_env_123";
    delete process.env.FADEN_API_URL;
    expect(await loadConfig()).toEqual({
      apiKey: "fdn_env_123",
      apiUrl: "https://api.faden.io",
      source: "env",
    });

    process.env.FADEN_API_URL = "https://custom.faden.test///";
    expect(await loadConfig()).toEqual({
      apiKey: "fdn_env_123",
      apiUrl: "https://custom.faden.test",
      source: "env",
    });
  });
});
