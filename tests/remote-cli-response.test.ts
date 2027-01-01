import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const conflict = { outcome: "rolled_back", conflict: "version" };
const responses = new Map([
  ["example.empty", Response.json({})],
  ["example.null", Response.json({ value: null })],
  ["example.conflict", Response.json({ value: conflict }, { status: 409 })],
  ["example.unrelated-conflict", Response.json(conflict, { status: 409 })],
  ["example.invalid-input", Response.json({ code: "validation" }, { status: 422 })],
]);

type JsonEnvelope = { ok: boolean; data?: Record<string, unknown>; error?: { message: string; code: string } };

async function runCli(args: readonly string[], origin: string, config: string) {
  const child = Bun.spawn(["bun", "apps/madarch/src/main.ts", ...args, "--json", "--api-url", origin], {
    env: { ...process.env, XDG_CONFIG_HOME: config, LC_ALL: "C" },
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(10_000),
  });
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  assert.equal(stderr, "");
  return { status, stdout: stdout.trim(), json: JSON.parse(stdout.trim()) as JsonEnvelope };
}

async function seedProfile(config: string, origin: string) {
  const profiles = join(config, "madarch", "cli-profiles");
  await mkdir(profiles, { recursive: true });
  await writeFile(
    join(profiles, "active.json"),
    JSON.stringify({ origin, token: "test-token", expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  );
}

void test(
  "remote CLI checks operation response envelopes and preserves version conflicts",
  { timeout: 45_000 },
  async (t) => {
    const config = await mkdtemp(join(tmpdir(), "madarch-cli-response-"));
    t.after(() => rm(config, { recursive: true, force: true }));
    let submitted: { contentType: string | null; body: string } | undefined;
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const name = new URL(request.url).searchParams.get("name") ?? "";
        if (name === "example.null")
          submitted = { contentType: request.headers.get("content-type"), body: await request.text() };
        return responses.get(name)?.clone() ?? new Response(null, { status: 404 });
      },
    });
    await seedProfile(config, server.url.origin);
    const run = (name: string) => runCli(["invoke", name], server.url.origin, config);
    const input = '{"nested": [null, false, {"text": "ёж"}]}';
    assert.deepEqual((await runCli(["invoke", "example.null", input], server.url.origin, config)).json, {
      ok: true,
      data: null,
    });
    assert.deepEqual(submitted, { contentType: "application/json", body: '{"nested":[null,false,{"text":"ёж"}]}' });
    const version = await run("example.conflict");
    assert.equal(version.status, 1);
    assert.equal(version.json.error?.code, "version_conflict");
    assert.match(version.stdout, /"conflict":"version"/);
    assert.equal((await run("example.unrelated-conflict")).json.error?.message, "Operation failed");
    assert.equal((await run("example.empty")).json.error?.message, "Operation failed");
    const invalid = await run("example.invalid-input");
    assert.equal(invalid.status, 1);
    assert.match(invalid.stdout, /Invalid input/);
  },
);

void test(
  "remote CLI status requires boolean health flags and preserves the reason",
  { timeout: 30_000 },
  async (t) => {
    const config = await mkdtemp(join(tmpdir(), "madarch-cli-status-"));
    t.after(() => rm(config, { recursive: true, force: true }));
    const valid = { live: true, ready: false, reason: "Activation is not ready" };
    let response = Response.json(valid);
    using server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => response.clone() });
    const status = () => runCli(["status"], server.url.origin, config);
    const okRes = await status();
    assert.equal(okRes.status, 0);
    assert.equal(okRes.json.ok, true);
    assert.equal(okRes.json.data?.live, true);
    assert.equal(okRes.json.data.ready, false);
    assert.equal(okRes.json.data.reason, valid.reason);
    response = Response.json({ live: true, ready: "false" });
    const badRes = await status();
    assert.equal(badRes.status, 1);
    assert.equal(badRes.json.ok, false);
    assert.equal(badRes.json.error?.code, "not_live");
  },
);
