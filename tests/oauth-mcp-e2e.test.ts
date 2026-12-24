import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { auth, authStore, type AuthStore } from "../packages/contracts/auth/src/index.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
import { operations, type OperationProvider, type OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { authOperations, createLocalAuth } from "../plugins/auth/local/src/index.ts";
import { createService } from "../plugins/auth/local/src/service.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { MemoryStore } from "./oauth-fixture.ts";

const PRINCIPAL = "11111111-1111-4111-8111-111111111111";
const VERIFIER = "v".repeat(48);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const REDIRECT = "https://ob.example/cb";
const schema = { type: "object", additionalProperties: false } as const;
const taskToken: ServiceToken<OperationProvider> = { name: "task.operations", version: "1.0.0" };
const taskOperations: OperationSpec[] = [
  {
    name: "task.list",
    description: "List tasks",
    mode: "read",
    permission: "task.read",
    entityKind: "work.task",
    inputSchema: schema,
    optionalInput: true,
    handler: () => Promise.resolve({ items: ["task-1"] }),
  },
];
const store = new MemoryStore() as unknown as AuthStore;
const authSvc = createService(store);
const storePlugin: Plugin = {
  manifest: { version: "0.1.0", id: "test-auth-store", requires: [], provides: [authStore] },
  setup: (ctx) => void ctx.provide(authStore, store),
};
const taskProvider: Plugin = {
  manifest: { version: "0.1.0", id: "task", requires: [], provides: [taskToken] },
  setup: (ctx) => void ctx.provide(taskToken, { owner: "task-owner", prefix: "task", operations: taskOperations }),
};
const permissions = ["task.read"];
const host = {
  current: () => ({
    principal: { id: PRINCIPAL },
    workspaceId: "ws-a",
    revision: "1",
    permissions,
    opaque: {},
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
  permissionsFor: (id: string) => (id === PRINCIPAL ? permissions : undefined),
};
async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port ?? 0;
  await probe.stop(true);
  return port;
}
let kernel: ReturnType<typeof createKernel>;
let origin = "";
let resource = "";
beforeAll(async () => {
  const port = await freePort();
  origin = `http://127.0.0.1:${String(port)}`;
  resource = `https://${new URL(origin).host}/mcp`;
  kernel = createKernel({
    plugins: [
      storePlugin,
      createLocalAuth(),
      createMcp(),
      taskProvider,
      createOperations({
        host,
        validator: createContractValidator(),
        providers: [{ token: taskToken, owner: "task-owner", prefix: "task" }],
      }),
      createWeb(
        {
          health: () => ({ live: true, ready: true }),
          plugins: () => [],
          port,
          origin,
          mcpScope: () => ({ workspaceId: "ws-a", revision: "1" }),
        },
        [],
        false,
        true,
      ),
    ],
    grants: {
      "test-auth-store": { read: [], provide: [authStore] },
      "auth-local": { read: [authStore], provide: [auth, authOperations] },
      mcp: { read: [], provide: [mcp] },
      task: { read: [], provide: [taskToken] },
      operations: { read: [taskToken], provide: [operations] },
      web: { read: [operations, auth, mcp], provide: [] },
    },
  });
  await kernel.start();
});
afterAll(() => kernel.stop());
const jsonGet = (path: string) => fetch(`${origin}${path}`, { headers: { accept: "application/json" } });
const jsonPost = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
function authorizeQuery(clientId: string, scope?: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource,
    state: "state-1",
  });
  if (scope !== undefined) params.set("scope", scope);
  return params.toString();
}
async function register(): Promise<string> {
  const res = await jsonPost("/oauth/register", { client_name: "OpenBot", redirect_uris: [REDIRECT] });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}
async function issueCode(clientId: string): Promise<string> {
  const login = await authSvc.createLoginCode(new AbortController().signal);
  const query = authorizeQuery(clientId);
  const loginRes = await jsonPost(`/oauth/authorize?${query}`, { login_code: login });
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  const approve = await jsonPost(`/oauth/authorize?${query}`, { decision: "approve" }, { cookie });
  const body = (await approve.json()) as { redirect: string };
  return new URL(body.redirect).searchParams.get("code") ?? "";
}
test("authorization metadata exposes entity operation prefixes", async () => {
  const clientId = await register();
  const res = await jsonGet(`/oauth/authorize?${authorizeQuery(clientId)}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { types: string[]; actions: string[]; workspaceId: string };
  expect(body.types).toEqual(["task"]);
  expect(body.actions).toEqual(["read"]);
  expect(body.workspaceId).toBe("ws-a");
  const bad = await jsonGet(`/oauth/authorize?${authorizeQuery(clientId, "read work.task")}`);
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toBe("invalid_request");
});
test("issues OAuth token accepted by /mcp for workspace task operations", async () => {
  const clientId = await register();
  const code = await issueCode(clientId);
  const tokenRes = await jsonPost("/oauth/token", {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    resource,
    code_verifier: VERIFIER,
  });
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as { access_token: string };
  const call = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${tokens.access_token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "operations.invoke", arguments: { name: "task.list", input: {} } },
    }),
  });
  expect(call.status).toBe(200);
  const body = (await call.json()) as { result?: { structuredContent?: unknown; isError?: boolean } };
  expect(body.result?.isError).toBeUndefined();
  expect(body.result?.structuredContent).toEqual({ items: ["task-1"] });
});
