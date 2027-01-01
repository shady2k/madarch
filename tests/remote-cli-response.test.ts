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
]);

async function invoke(name: string, origin: string, config: string) {
  const child = Bun.spawn(["bun", "apps/madarch/src/main.ts", "invoke", name, "--api-url", origin], {
    env: { ...process.env, XDG_CONFIG_HOME: config },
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
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const name = url.searchParams.get("name") ?? "";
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

    const run = (name: string) => invoke(name, origin, config);
    assert.deepEqual(await run("example.null"), { status: 0, stdout: "null" });
    const version = await run("example.conflict");
    assert.equal(version.status, 1);
    assert.match(version.stdout, /"conflict":"version"/);
    assert.deepEqual(await run("example.unrelated-conflict"), {
      status: 1,
      stdout: '{"error":"Operation failed"}',
    });
    assert.deepEqual(await run("example.empty"), {
      status: 1,
      stdout: '{"error":"Operation failed"}',
    });
  },
);
