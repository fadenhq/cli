import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./client.js";
import { summarizeCsv } from "./commands/bulk.js";
import { createProgram } from "./program.js";

function makeFakeApi(responses: Record<string, unknown> = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const respond = (path: string) => {
    const hit = Object.entries(responses).find(([prefix]) => path.startsWith(prefix));
    return Promise.resolve(hit ? hit[1] : {});
  };
  const api = {
    calls,
    get: (path: string) => (calls.push({ method: "GET", path }), respond(path)),
    post: (path: string, body?: unknown) => (calls.push({ method: "POST", path, body }), respond(path)),
    patch: (path: string, body?: unknown) => (calls.push({ method: "PATCH", path, body }), respond(path)),
    put: (path: string, body?: unknown) => (calls.push({ method: "PUT", path, body }), respond(path)),
    delete: (path: string) => (calls.push({ method: "DELETE", path }), respond(path)),
    postRaw: (path: string, body?: unknown) => (calls.push({ method: "POST", path, body }), respond(path)),
    putRaw: (path: string, body?: unknown) => (calls.push({ method: "PUT", path, body }), respond(path)),
  };
  return api as unknown as ApiClient & { calls: typeof calls };
}

let stdout: string[];
let stderr: string[];

beforeEach(() => {
  stdout = [];
  stderr = [];
  process.exitCode = undefined;
  vi.spyOn(console, "log").mockImplementation((s: string) => void stdout.push(s));
  vi.spyOn(console, "error").mockImplementation((s: string) => void stderr.push(s));
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe("CLI program (in-process)", () => {
  it("applies --caption overrides during posts create --dry-run preflight", async () => {
    const api = makeFakeApi();
    const program = createProgram({ client: async () => api, version: "0.4.1" });

    await program.parseAsync([
      "node",
      "faden",
      "--output",
      "json",
      "posts",
      "create",
      "-p",
      "x,linkedin",
      "-c",
      "a".repeat(500),
      "--caption",
      "x=Short X copy",
      "--dry-run",
    ]);

    expect(process.exitCode).toBeUndefined();
    expect(api.calls).toEqual([]);
    const out = JSON.parse(stdout.join("\n"));
    expect(out.ok).toBe(true);
    expect(out.perPlatform).toEqual([
      { platform: "x", contentLength: 12, maxContentLength: 280, ok: true },
      { platform: "linkedin", contentLength: 500, maxContentLength: 3000, ok: true },
    ]);
  });

  it("forwards --reflow on posts cancel and reflects it in --dry-run", async () => {
    const api = makeFakeApi({ "/v1/posts/pst_1": { id: "pst_1", status: "scheduled" } });
    const program = createProgram({ client: async () => api });

    await program.parseAsync(["node", "faden", "--output", "json", "posts", "cancel", "pst_1", "--reflow", "--dry-run"]);
    expect(JSON.parse(stdout.join("\n"))).toMatchObject({
      dryRun: true,
      wouldCancel: true,
      request: { method: "DELETE", path: "/v1/posts/pst_1?reflow=true" },
    });

    stdout = [];
    const program2 = createProgram({ client: async () => api });
    await program2.parseAsync(["node", "faden", "--output", "json", "posts", "cancel", "pst_1", "--reflow"]);
    expect(api.calls.at(-1)).toEqual({ method: "DELETE", path: "/v1/posts/pst_1?reflow=true" });
  });

  it("prints the created webhook id in the webhooks add next-step hint", async () => {
    const api = makeFakeApi({ "/v1/webhooks": { id: "wh_real_42", secret: "whsec_x" } });
    const program = createProgram({ client: async () => api });

    await program.parseAsync(["node", "faden", "--output", "json", "webhooks", "add", "https://example.com/hook"]);

    expect(stderr.join("\n")).toContain("faden webhooks test wh_real_42");
  });

  it("URL-encodes path parameters across commands", async () => {
    const api = makeFakeApi({
      "/v1/accounts/acc%2F1/boards": { boards: [] },
      "/v1/webhooks/wh%2F1/test": { ok: true, status: 200, durationMs: 12 },
    });
    const runCmd = (args: string[]) =>
      createProgram({ client: async () => api }).parseAsync(["node", "faden", "--output", "json", ...args]);

    await runCmd(["posts", "get", "pst/1"]);
    await runCmd(["accounts", "rename", "acc/1", "brand"]);
    await runCmd(["accounts", "boards", "acc/1"]);
    await runCmd(["webhooks", "test", "wh/1"]);
    await runCmd(["keys", "revoke", "key/1", "--yes"]);

    expect(api.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /v1/posts/pst%2F1",
      "PATCH /v1/accounts/acc%2F1",
      "GET /v1/accounts/acc%2F1/boards",
      "POST /v1/webhooks/wh%2F1/test",
      "DELETE /v1/keys/key%2F1",
    ]);
  });

  it("covers platforms list & validate (offline, text + json, pass & fail) (#212)", async () => {
    const runCmd = (args: string[]) => createProgram().parseAsync(["node", "faden", ...args]);

    await runCmd(["--output", "text", "platforms", "list", "-p", "x"]);
    expect(stdout.join("\n")).toContain("280");

    await expect(runCmd(["platforms", "list", "-p", "not-a-platform"])).rejects.toThrow(/unknown platform/);

    stdout = [];
    await runCmd(["--output", "json", "validate", "-p", "pinterest", "-c", "Pin", "-m", "https://cdn.test/a.jpg", "--board", "b1"]);
    expect(JSON.parse(stdout.join("\n")).ok).toBe(true);
    expect(process.exitCode).toBeUndefined();

    stdout = [];
    await runCmd(["--output", "json", "validate", "-p", "x", "-c", "a".repeat(300)]);
    expect(JSON.parse(stdout.join("\n")).ok).toBe(false);
    expect(process.exitCode).toBe(3);
  });

  it("covers queue list & set (dry-run, live PUT, and invalid slot) (#212)", async () => {
    const api = makeFakeApi({ "/v1/queue": { timezone: "UTC", slots: [{ weekday: 1, time: "09:00" }] } });
    const runCmd = (args: string[]) =>
      createProgram({ client: async () => api }).parseAsync(["node", "faden", "--output", "json", ...args]);

    await runCmd(["queue", "list"]);
    await runCmd(["queue", "set", "-z", "Europe/Berlin", "-s", "mon@09:00", "-s", "thu@17:30", "--dry-run"]);
    expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ dryRun: true, request: { method: "PUT", path: "/v1/queue" } });

    await runCmd(["queue", "set", "-z", "Europe/Berlin", "-s", "mon@09:00"]);
    expect(api.calls.at(-1)).toEqual({
      method: "PUT",
      path: "/v1/queue",
      body: { timezone: "Europe/Berlin", slots: [{ weekday: 1, time: "09:00" }] },
    });

    await expect(runCmd(["queue", "set", "-z", "UTC", "-s", "funday@99:99"])).rejects.toThrow(/invalid slot/);
  });

  it("covers keys list, create, and revoke (--dry-run found/not-found) (#212)", async () => {
    const api = makeFakeApi({ "/v1/keys": { keys: [{ id: "k_1", name: "ci" }] } });
    const runCmd = (args: string[]) =>
      createProgram({ client: async () => api }).parseAsync(["node", "faden", "--output", "json", ...args]);

    await runCmd(["keys", "list"]);
    await runCmd(["keys", "create", "deploy"]);
    expect(api.calls.at(-1)).toEqual({ method: "POST", path: "/v1/keys", body: { name: "deploy" } });

    await runCmd(["keys", "revoke", "k_1", "--dry-run"]);
    expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ dryRun: true, found: true });
    expect(process.exitCode).toBeUndefined();

    await runCmd(["keys", "revoke", "k_missing", "--dry-run"]);
    expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ dryRun: true, found: false });
    expect(process.exitCode).toBe(4);
  });

  it("covers webhooks list, update, deliveries (--all pagination), test failure exit, and rm (#212)", async () => {
    const api = makeFakeApi({
      "/v1/webhooks": { webhooks: [{ id: "wh_1", url: "https://a.test/hook" }] },
    });
    const origGet = api.get.bind(api);
    api.get = ((path: string) => {
      if (path.startsWith("/v1/webhooks/wh_1/deliveries")) {
        api.calls.push({ method: "GET", path });
        const params = new URL(path, "http://t").searchParams;
        expect(params.get("status")).toBe("failed");
        const cursor = params.get("cursor");
        if (cursor === null) return Promise.resolve({ deliveries: [{ id: "d1" }], nextCursor: "cur_2" });
        if (cursor === "cur_2") return Promise.resolve({ deliveries: [{ id: "d2" }], nextCursor: null });
        throw new Error(`unexpected cursor: ${cursor}`);
      }
      return origGet(path);
    }) as typeof api.get;
    const origPost = api.post.bind(api);
    api.post = ((path: string, body?: unknown) => {
      if (path === "/v1/webhooks/wh_1/test") {
        api.calls.push({ method: "POST", path, body });
        return Promise.resolve({ ok: false, status: 500, durationMs: 42 });
      }
      return origPost(path, body);
    }) as typeof api.post;

    const runCmd = (args: string[]) =>
      createProgram({ client: async () => api }).parseAsync(["node", "faden", "--output", "json", ...args]);

    await runCmd(["webhooks", "list"]);
    await runCmd(["webhooks", "update", "wh_1", "-e", "all", "--status", "active"]);
    expect(api.calls.at(-1)).toEqual({ method: "PATCH", path: "/v1/webhooks/wh_1", body: { events: null, status: "active" } });
    await expect(runCmd(["webhooks", "update", "wh_1"])).rejects.toThrow(/nothing to change/);
    await expect(runCmd(["webhooks", "update", "wh_1", "--status", "bogus"])).rejects.toThrow(/unknown status/);

    await runCmd(["webhooks", "deliveries", "wh_1", "--status", "failed", "--all"]);
    expect(JSON.parse(stdout.at(-1)!)).toEqual({ deliveries: [{ id: "d1" }, { id: "d2" }], nextCursor: null });

    await runCmd(["webhooks", "test", "wh_1"]);
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;

    await runCmd(["webhooks", "rm", "wh_1", "--dry-run"]);
    expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ dryRun: true, found: true });
    await runCmd(["webhooks", "rm", "wh_1"]);
    expect(api.calls.at(-1)).toEqual({ method: "DELETE", path: "/v1/webhooks/wh_1" });
  });

  it("covers accounts list, connect (OAuth + Bluesky), and disconnect (#212)", async () => {
    const api = makeFakeApi({
      "/v1/accounts/x/connect": { authUrl: "https://x.com/oauth" },
      "/v1/accounts/bluesky/connect": { accounts: ["alice.bsky.social"] },
      "/v1/accounts": { accounts: [{ id: "acc_1", handle: "main", platform: "x", status: "active" }] },
    });
    const runCmd = (args: string[]) =>
      createProgram({ client: async () => api }).parseAsync(["node", "faden", "--output", "json", ...args]);

    await runCmd(["accounts", "list"]);
    await runCmd(["accounts", "connect", "x"]);
    await expect(runCmd(["accounts", "connect", "bluesky"])).rejects.toThrow(/app password/);
    await runCmd(["accounts", "connect", "bluesky", "--identifier", "alice.bsky.social", "--app-password", "pw"]);
    expect(api.calls.at(-1)).toEqual({
      method: "POST",
      path: "/v1/accounts/bluesky/connect",
      body: { identifier: "alice.bsky.social", appPassword: "pw" },
    });

    await runCmd(["accounts", "disconnect", "main", "--dry-run"]);
    expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ dryRun: true });
    await runCmd(["accounts", "disconnect", "main"]);
    expect(api.calls.at(-1)).toEqual({ method: "DELETE", path: "/v1/accounts/acc_1" });
  });

  it("covers media list (--all), media rm, posts list/edit/approve/retry/analytics/create, bulk import, and whoami/usage (#212)", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "faden-prog-"));
    const csvFile = join(dir, "posts.csv");
    await writeFile(csvFile, "content,platforms\nhello,x\n");

    const api = makeFakeApi({
      "/v1/media": { media: [{ id: "m_1", mimeType: "image/png", posts: [] }], nextCursor: null },
      "/v1/posts/p_1/analytics": { postId: "p_1", targets: [] },
      "/v1/posts/p_1": {
        id: "p_1",
        status: "failed",
        targets: [{ accountId: "acc_1", handle: "main", platform: "x", status: "failed" }],
      },
      "/v1/posts": { posts: [{ id: "p_1" }], nextCursor: null },
      "/v1/whoami": { workspace: { id: "ws_1", name: "Acme" } },
      "/v1/usage": { plan: "pro" },
    });
    const runCmd = (args: string[]) =>
      createProgram({ client: async () => api }).parseAsync(["node", "faden", "--output", "json", ...args]);

    await runCmd(["media", "list", "--all"]);
    await runCmd(["media", "rm", "m_1", "--dry-run"]);
    expect(JSON.parse(stdout.at(-1)!)).toMatchObject({ dryRun: true, found: true });
    await runCmd(["media", "rm", "m_1", "--yes"]);
    expect(api.calls.at(-1)).toEqual({ method: "DELETE", path: "/v1/media/m_1" });

    await runCmd(["posts", "list", "--status", "draft", "--platform", "x", "--all"]);
    await runCmd(["posts", "edit", "p_1", "-c", "edited", "--at", "2026-09-01T10:00Z"]);
    expect(api.calls.at(-1)).toMatchObject({ method: "PATCH", path: "/v1/posts/p_1", body: { content: "edited" } });
    await expect(runCmd(["posts", "edit", "p_1"])).rejects.toThrow(/nothing to edit/);

    await runCmd(["posts", "approve", "p_1", "--dry-run"]);
    await runCmd(["posts", "approve", "p_1", "--at", "2026-09-01T10:00Z"]);
    expect(api.calls.at(-1)).toEqual({
      method: "POST",
      path: "/v1/posts/p_1/approve",
      body: { scheduledFor: "2026-09-01T10:00:00.000Z" },
    });

    await runCmd(["posts", "retry", "p_1", "--target", "unknown-acc", "--dry-run"]);
    expect(process.exitCode).toBe(3);
    process.exitCode = undefined;
    await runCmd(["posts", "retry", "p_1", "--target", "main"]);
    expect(api.calls.at(-1)).toEqual({ method: "POST", path: "/v1/posts/p_1/retry", body: { targets: ["main"] } });

    await runCmd(["posts", "analytics", "p_1"]);
    await runCmd([
      "posts",
      "create",
      "-p",
      "x",
      "-c",
      "ship it",
      "--accounts",
      "main",
      "--queue",
      "--idempotency-key",
      "idem-1",
    ]);
    expect(api.calls.at(-1)).toMatchObject({ method: "POST", path: "/v1/posts", body: { content: "ship it", useQueue: true } });

    await runCmd(["bulk", "import", csvFile, "--dry-run"]);
    await runCmd(["bulk", "import", csvFile, "--idempotency-key", "bulk-1"]);
    expect(api.calls.at(-1)?.path).toBe("/v1/posts/bulk");

    const prevKey = process.env.FADEN_API_KEY;
    process.env.FADEN_API_KEY = "fdn_test_key";
    try {
      await runCmd(["whoami"]);
    } finally {
      if (prevKey === undefined) delete process.env.FADEN_API_KEY;
      else process.env.FADEN_API_KEY = prevKey;
    }
    await runCmd(["usage"]);
  });
});

describe("summarizeCsv", () => {
  it("counts quoted multi-line CSV records as single data rows", () => {
    const csv = 'content,platforms\n"Line 1\nLine 2",x\n"With ""quotes""\r\nstill row 2",linkedin\n';
    expect(summarizeCsv(csv)).toEqual({
      header: "content,platforms",
      rowCount: 2,
    });
  });

  it("handles empty and header-only inputs", () => {
    expect(summarizeCsv("")).toEqual({ header: null, rowCount: 0 });
    expect(summarizeCsv("content,platforms\n")).toEqual({ header: "content,platforms", rowCount: 0 });
  });
});
