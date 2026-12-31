import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const db = process.env.MADARCH_TEST_PG_URL;
const binary = ".tmp/madarch";

type RpcResult = {
  result?: { tools?: { name: string }[]; isError?: boolean };
  error?: { message?: string };
};

const postJson = (origin: string, path: string, body: object, headers?: Record<string, string>) =>
  fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ok) => {
    server.listen(0, "127.0.0.1", ok);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  await new Promise<void>((ok) => {
    server.close(() => {
      ok();
    });
  });
  return addr.port;
}

async function waitForHealth(origin: string) {
  const stop = Date.now() + 15_000;
  while (Date.now() < stop) {
    if ((await fetch(`${origin}/health`).catch(() => undefined))?.ok) return;
    await Bun.sleep(150);
  }
  throw new Error("Test server unavailable");
}

function mcpCall(origin: string, token: string, method: string, params?: object) {
  return fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function pairMcpClient(origin: string, cookie: string) {
  const started = await postJson(origin, "/api/pairing/mcp/requests", { name: "Direct HTTP MCP test" });
  assert.equal(started.status, 201);
  const { code, claim } = (await started.json()) as { code: string; claim: string };
  assert.equal(
    (await postJson(origin, "/api/pairing/approve", { code, name: "Direct HTTP MCP test" }, { origin, cookie })).status,
    200,
  );
  const claimed = await postJson(origin, "/api/pairing/claim", { claim });
  assert.equal(claimed.status, 200);
  return (await claimed.json()) as { token: string; actorId: string };
}

async function verifyMcpHttp(origin: string) {
  const login = await postJson(origin, "/api/auth/local", {}, { origin });
  assert.equal(login.status, 204);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const created = await postJson(
    origin,
    "/api/operations/invoke?name=workspace.create",
    { name: "MCP HTTP Test", template: "product-management" },
    { cookie, origin, "x-madarch-request": "invoke" },
  );
  assert.equal(created.status, 200);

  const { token, actorId } = await pairMcpClient(origin, cookie);
  const listed = await mcpCall(origin, token, "tools/list");
  assert.equal(listed.status, 200);
  const listedBody = (await listed.json()) as RpcResult;
  const toolNames = (listedBody.result?.tools ?? []).map((tool) => tool.name);
  assert.deepEqual(toolNames, [
    "madarch_types",
    "madarch_search",
    "madarch_show",
    "madarch_text",
    "madarch_neighbors",
    "madarch_impact",
    "madarch_write",
  ]);
  const typesRes = await mcpCall(origin, token, "tools/call", { name: "madarch_types", arguments: {} });
  assert.equal(typesRes.status, 200);
  assert.equal(((await typesRes.json()) as RpcResult).result?.isError, undefined);

  assert.equal((await postJson(origin, "/api/pairing/revoke", { actorId }, { origin, cookie })).status, 200);
  assert.equal((await mcpCall(origin, token, "tools/list")).status, 401);
}

void test(
  "POST /mcp with paired Bearer token lists the 7 tools and rejects revoked token with 401",
  { skip: !db, timeout: 60_000 },
  async () => {
    const port = await freePort();
    const origin = `http://127.0.0.1:${String(port)}`;
    const root = mkdtempSync(join(tmpdir(), "madarch-mcp-http-"));
    const server = Bun.spawn([binary, "serve", "--no-open"], {
      env: {
        ...process.env,
        MADARCH_PG_URL: db,
        MADARCH_HOME: root,
        XDG_CONFIG_HOME: root,
        MADARCH_WEB_PORT: String(port),
        MADARCH_WEB_HOST: "127.0.0.1",
        MADARCH_WEB_ORIGIN: origin,
        MADARCH_PAIRING_APPROVAL: undefined,
        MADARCH_ALLOW_INSECURE_HTTP: undefined,
      },
      stdout: "ignore",
      stderr: "inherit",
    });
    try {
      await waitForHealth(origin);
      await verifyMcpHttp(origin);
    } finally {
      server.kill();
      await server.exited;
      rmSync(root, { recursive: true, force: true });
    }
  },
);
