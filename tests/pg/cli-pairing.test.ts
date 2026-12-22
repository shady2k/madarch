import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const db = process.env.MADARCH_TEST_PG_URL;
const port = 18452;
const origin = `http://127.0.0.1:${String(port)}`;
const binary = ".tmp/madarch";
const rpc = (id: number, name: string, args: object) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});
const payload = { identifier: "UC-1", name: "First flight", requestId: "create" };
const parse = (raw: string): unknown => JSON.parse(raw);
async function waitFor<T>(tryOnce: () => Promise<T | undefined>) {
  const stop = Date.now() + 15_000;
  while (Date.now() < stop) {
    const result = await tryOnce();
    if (result !== undefined) return result;
    await Bun.sleep(150);
  }
  throw new Error("Test server or pairing prompt unavailable");
}

type Post = (path: string, input: unknown, headers?: Record<string, string>) => Promise<Response>;
async function pair(
  post: Post,
  auth: string,
  pairing: { stderr: ReadableStream<Uint8Array>; exited: Promise<number> },
) {
  const stream = pairing.stderr.getReader();
  const prompt = await stream.read();
  const code = new TextDecoder().decode(prompt.value).match(/code: ([\w-]+)/)?.[1];
  assert.ok(code);
  assert.equal((await post("/api/pairing/approve", { code }, { origin })).status, 403);
  assert.equal(
    (await post("/api/pairing/approve", { code }, { origin: "https://foreign.invalid", authorization: auth })).status,
    403,
  );
  assert.equal((await post("/api/pairing/approve", { code }, { origin, authorization: auth })).status, 200);
  assert.equal(await pairing.exited, 0);
}
async function verifyCrud(call: (args: string[]) => Promise<unknown>, env: NodeJS.ProcessEnv) {
  const descriptions = await call(["list"]);
  assert.ok(
    Array.isArray(descriptions) &&
      descriptions.includes("use-case.delete") &&
      !descriptions.includes("workspace.create"),
  );
  const made = (await call(["invoke", "use-case.create", JSON.stringify(payload)])) as {
    value: { entity: { id: string; version: number } };
  };
  const { id, version } = made.value.entity;
  assert.ok(await call(["ls", "--json"]));
  assert.ok(await call(["show", id, "--json"]));
  const remove = rpc(1, "operations.invoke", {
    name: "use-case.delete",
    input: { id, expectedVersion: version, requestId: "remove" },
  });
  const mcp = Bun.spawn([binary, "mcp"], {
    env,
    stdin: new Blob([JSON.stringify(remove), "\n"]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = await new Response(mcp.stdout).text();
  assert.equal(await mcp.exited, 0);
  assert.deepEqual((parse(output) as { result: { structuredContent: unknown } }).result.structuredContent, {
    outcome: "committed",
  });
  assert.equal(await call(["invoke", "use-case.get", JSON.stringify({ id })]), null);
}
async function verifyServer(env: NodeJS.ProcessEnv, auth: string, post: Post) {
  const command = (args: string[]) =>
    Bun.spawn([binary, ...args, "--api-url", origin], {
      env: { ...env, MADARCH_PG_URL: "unused-client-pg-url", MADARCH_GRAPH: "memory" },
      stdout: "pipe",
      stderr: "pipe",
    });
  const call = async (args: string[]) => {
    const proc = command(args);
    const text = await new Response(proc.stdout).text();
    assert.equal(await proc.exited, 0, text);
    return parse(text);
  };
  await waitFor(async () => ((await fetch(origin + "/health").catch(() => undefined))?.ok ? true : undefined));
  assert.equal((await fetch(origin + "/api/operations")).status, 401);
  const boot = await post(
    "/api/operations/invoke?name=workspace.create",
    { name: "First", template: "product-management" },
    {
      authorization: auth,
      origin,
      "x-madarch-request": "invoke",
    },
  );
  assert.equal(boot.status, 200);
  const pairing = command(["connect"]);
  try {
    await pair(post, auth, pairing);
  } finally {
    pairing.kill();
  }
  const profile = join(env.XDG_CONFIG_HOME ?? "", "madarch/cli-profiles/active.json");
  assert.equal(statSync(profile).mode & 0o777, 0o600);
  await verifyCrud(call, env);
}
void test("compiled CLI and MCP pair through one PostgreSQL server", { skip: !db, timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "madarch-pairing-"));
  const approval = crypto.randomUUID();
  const env = {
    ...process.env,
    MADARCH_HOME: root,
    XDG_CONFIG_HOME: root,
    MADARCH_WEB_PORT: String(port),
    MADARCH_PAIRING_APPROVAL: approval,
  };
  const server = Bun.spawn([binary, "serve", "--no-open"], {
    env: { ...env, MADARCH_PG_URL: db },
    stdout: "ignore",
    stderr: "inherit",
  });
  const auth = `Basic ${btoa(`operator:${approval}`)}`;
  const post = (path: string, input: unknown, headers?: Record<string, string>) =>
    fetch(origin + path, {
      method: "POST",
      body: JSON.stringify(input),
      headers: { "content-type": "application/json", ...headers },
    });
  try {
    await verifyServer(env, auth, post);
  } finally {
    server.kill();
    await server.exited;
    rmSync(root, { recursive: true, force: true });
  }
});
