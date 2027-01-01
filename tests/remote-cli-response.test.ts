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

async function runCli(args: readonly string[], origin: string, config: string) {
  const child = Bun.spawn(["bun", "apps/madarch/src/main.ts", ...args, "--api-url", origin], {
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
  return { status, stdout: stdout.trim() };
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
    const origin = server.url.origin;
    const profiles = join(config, "madarch", "cli-profiles");
    await mkdir(profiles, { recursive: true });
    await writeFile(
      join(profiles, "active.json"),
      JSON.stringify({ origin, token: "test-token", expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    );

    const run = (name: string) => runCli(["invoke", name], origin, config);
    const input = '{"nested": [null, false, {"text": "ёж"}]}';
    assert.deepEqual(await runCli(["invoke", "example.null", input], origin, config), { status: 0, stdout: "null" });
    assert.deepEqual(submitted, { contentType: "application/json", body: '{"nested":[null,false,{"text":"ёж"}]}' });
    const version = await run("example.conflict");
    assert.equal(version.status, 1);
    assert.match(version.stdout, /"conflict":"version"/);
    assert.deepEqual(await run("example.unrelated-conflict"), {
      status: 1,
      stdout: '{"error":"Operation failed"}',
    });
    assert.deepEqual(await run("example.empty"), { status: 1, stdout: '{"error":"Operation failed"}' });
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
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => response.clone(),
    });
    const status = () => runCli(["status"], server.url.origin, config);
    assert.deepEqual(await status(), { status: 0, stdout: JSON.stringify(valid) });
    response = Response.json({ live: true, ready: "false" });
    assert.deepEqual(await status(), { status: 1, stdout: '{"error":"Operation failed"}' });
  },
);
