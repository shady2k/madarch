import { z } from "zod";
import { graphValue, type GraphValue } from "../packages/contracts/graph/src/index.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { auth, authStore, type AuthStore } from "../packages/contracts/auth/src/index.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
import {
  entityTypeMap,
  operations,
  type OperationProvider,
  type OperationSpec,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { authOperations, createLocalAuth } from "../plugins/auth/local/src/index.ts";
import { createService } from "../plugins/auth/local/src/service.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createOAuthFixture, MemoryStore } from "./oauth-fixture.ts";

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
    locales: { en: { title: "List tasks" }, ru: { title: "Список задач" } },
    mode: "read",
    permission: "task.read",
    entityKind: "work.task",
    inputSchema: schema,
    optionalInput: true,
    handler: () => Promise.resolve({ items: ["task-1"] }),
  },
];
const unsupported = () => Promise.reject(new Error("Unexpected auth store call"));
const store: AuthStore = Object.assign(new MemoryStore(), {
  issueToken: unsupported,
  listTokens: unsupported,
  revokeToken: unsupported,
  createPairing: unsupported,
  approvePairing: unsupported,
  rejectPairing: unsupported,
  claimPairing: unsupported,
});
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
const jsonPost = (path: string, body: GraphValue, headers: Record<string, string> = {}) =>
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
test("authorization metadata exposes registered entity kinds", async () => {
  const clientId = await register();
  const res = await jsonGet(`/oauth/authorize?${authorizeQuery(clientId)}`);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { types: string[]; actions: string[]; workspaceId: string };
  expect(body.types).toEqual(["work.task"]);
  expect(body.actions).toEqual(["read"]);
  expect(body.workspaceId).toBe("ws-a");
  const legacy = await jsonGet(`/oauth/authorize?${authorizeQuery(clientId, "read task")}`);
  expect(legacy.status).toBe(200);
  expect(((await legacy.json()) as { types: string[] }).types).toEqual(["work.task"]);
  const bad = await jsonGet(`/oauth/authorize?${authorizeQuery(clientId, "read unknown")}`);
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: string }).error).toBe("invalid_request");
});
const legacyRedirect = "https://ob.example/cb";
const legacyResource = "https://m.example/mcp";
type Fixture = ReturnType<typeof createOAuthFixture>;
async function legacyFixture(): Promise<{ fixture: Fixture; origin: string }> {
  const fixture = createOAuthFixture({
    types: () => ({ known: ["test.task", "test.adr"], aliases: { task: "test.task", adr: "test.adr" } }),
  });
  return { fixture, origin: await fixture.start() };
}
async function legacyClient(origin: string): Promise<string> {
  const res = await fetch(`${origin}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ client_name: "Legacy", redirect_uris: [legacyRedirect] }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}
function legacyQuery(clientId: string, scope: string): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: legacyRedirect,
    response_type: "code",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: legacyResource,
    state: "state-1",
    scope,
  });
  return params.toString();
}
async function approveLegacy(fixture: Fixture, origin: string, query: string): Promise<string> {
  const metadata = await fetch(`${origin}/oauth/authorize?${query}`, { headers: { accept: "application/json" } });
  expect(metadata.status).toBe(200);
  expect(((await metadata.json()) as { types: string[] }).types).toEqual(["test.task"]);
  const loginRes = await fetch(`${origin}/oauth/authorize?${query}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ login_code: await fixture.loginCode() }),
  });
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  const approve = await fetch(`${origin}/oauth/authorize?${query}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", cookie },
    body: JSON.stringify({ decision: "approve" }),
  });
  const body = (await approve.json()) as { redirect: string };
  return new URL(body.redirect).searchParams.get("code") ?? "";
}
async function seedLegacyRefresh(fixture: Fixture, clientId: string): Promise<string> {
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const seedCode = "code.seed";
  await fixture.store.createOAuthCode(digest(seedCode), {
    clientId,
    principalId: PRINCIPAL,
    workspaceId: "ws-a",
    resource: legacyResource,
    redirectUri: legacyRedirect,
    actions: ["read"],
    types: ["task"],
    codeChallenge: CHALLENGE,
  });
  const refreshToken = `refresh.${"e".repeat(43)}`;
  const issued = await fixture.store.exchangeOAuthCode({
    codeHash: digest(seedCode),
    clientId,
    redirectUri: legacyRedirect,
    resource: legacyResource,
    codeChallenge: CHALLENGE,
    accessHash: digest(`oauth.${"d".repeat(43)}`),
    refreshHash: digest(refreshToken),
  });
  expect(issued?.types).toEqual(["task"]);
  return refreshToken;
}
test("rejects an ambiguous legacy short entity type", async () => {
  const descriptor = (name: string, kind: string) => ({
    name,
    owner: "shared-owner",
    description: name,
    registeredEntityKind: kind,
  });
  const types = entityTypeMap([descriptor("shared.list", "alpha.shared"), descriptor("shared.other", "beta.shared")]);
  expect(types.aliases).toEqual({});
  const fixture = createOAuthFixture({ types: () => types });
  const origin = await fixture.start();
  try {
    const clientId = await legacyClient(origin);
    const denied = await fetch(`${origin}/oauth/authorize?${legacyQuery(clientId, "read shared")}`, {
      headers: { accept: "application/json" },
    });
    expect(denied.status).toBe(400);
    expect(((await denied.json()) as { error: string }).error).toBe("invalid_request");
    const allowed = await fetch(`${origin}/oauth/authorize?${legacyQuery(clientId, "read alpha.shared")}`, {
      headers: { accept: "application/json" },
    });
    expect(allowed.status).toBe(200);
    expect(((await allowed.json()) as { types: string[] }).types).toEqual(["alpha.shared"]);
  } finally {
    await fixture.stop();
  }
});
test("translates already-issued short OAuth scopes to registered kinds", async () => {
  const { fixture, origin } = await legacyFixture();
  try {
    const clientId = await legacyClient(origin);
    const code = await approveLegacy(fixture, origin, legacyQuery(clientId, "read task"));
    const tokenRes = await fetch(`${origin}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: legacyRedirect,
        resource: legacyResource,
        code_verifier: VERIFIER,
      }),
    });
    expect(tokenRes.status).toBe(200);
    expect(((await tokenRes.json()) as { scope: string }).scope).toBe("read test.task");
  } finally {
    await fixture.stop();
  }
});
test("refreshes already-issued short OAuth grants to registered kinds", async () => {
  const { fixture, origin } = await legacyFixture();
  try {
    const clientId = await legacyClient(origin);
    const refreshToken = await seedLegacyRefresh(fixture, clientId);
    const refreshed = await fetch(`${origin}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        resource: legacyResource,
        scope: "read test.task",
      }),
    });
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as { scope: string }).scope).toBe("read test.task");
  } finally {
    await fixture.stop();
  }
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
  const body = z
    .object({
      result: z.object({ structuredContent: graphValue.optional(), isError: z.boolean().optional() }).optional(),
    })
    .parse(await call.json());
  expect(body.result?.isError).toBeUndefined();
  expect(body.result?.structuredContent).toEqual({ items: ["task-1"] });
});
