import { listTools, invokeTool } from "../plugins/interface/mcp/src/tools.ts";
import { textSchema } from "../packages/graph-query/src/graph-query.operation-schemas.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { auth, authStore, type AuthGrant, type AuthStore } from "../packages/contracts/auth/src/index.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
import { operations, type OperationProvider, type OperationSpec } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin, ServiceToken } from "../packages/plugin-api/src/index.ts";
import { authOperations, createLocalAuth } from "../plugins/auth/local/src/index.ts";
import { entityInputs } from "../packages/entity-runtime/src/entity-inputs.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";

const TOKEN = `client.${"a".repeat(43)}`;
const TOKEN_HASH = createHash("sha256").update(TOKEN).digest("hex");
const OAUTH = `oauth.${"c".repeat(43)}`;
const OAUTH_HASH = createHash("sha256").update(OAUTH).digest("hex");
const FAR_FUTURE = 3_600_000;
let currentGrant: AuthGrant | undefined = {
  grantId: "grant-1",
  principalId: "cli",
  workspaceId: "ws-a",
  actions: ["read"],
  types: ["test.task"],
  expiresAt: new Date(Date.now() + FAR_FUTURE).toISOString(),
};
const fail = () => Promise.reject(new Error("Unexpected auth store call"));
const store: AuthStore = {
  createLoginCode: fail,
  createSession: fail,
  consumeLoginCode: fail,
  revokeSession: fail,
  findSession: fail,
  findToken: (hash) => Promise.resolve(hash === TOKEN_HASH ? currentGrant : undefined),
  issueToken: fail,
  listTokens: fail,
  revokeToken: fail,
  createPairing: fail,
  approvePairing: fail,
  rejectPairing: fail,
  claimPairing: fail,
  registerOAuthClient: fail,
  findOAuthClient: fail,
  createOAuthCode: fail,
  exchangeOAuthCode: fail,
  rotateRefreshToken: fail,
  findAccessToken: (hash) => Promise.resolve(hash === OAUTH_HASH ? currentGrant : undefined),
  revokeOAuthToken: fail,
};
const storePlugin: Plugin = {
  manifest: { version: "0.1.0", id: "test-auth-store", requires: [], provides: [authStore] },
  setup: (ctx) => void ctx.provide(authStore, store),
};
const schema = { type: "object", additionalProperties: false } as const;
const spec = (name: string, mode: "read" | "write", permission: string, handler?: OperationSpec["handler"]) => ({
  name,
  description: name,
  locales: { en: { title: `Operation ${name}` }, ru: { title: `Операция ${name}` } },
  entityKind: `test.${name.slice(0, name.indexOf("."))}`,
  mode,
  permission,
  inputSchema: schema,
  optionalInput: true as const,
  handler: handler ?? (() => Promise.resolve("ok")),
});
const taskToken: ServiceToken<OperationProvider> = { name: "task.operations", version: "1.0.0" };
const adrToken: ServiceToken<OperationProvider> = { name: "adr.operations", version: "1.0.0" };
const softwareSystemToken: ServiceToken<OperationProvider> = { name: "software-system.operations", version: "1.0.0" };
const repositoryToken: ServiceToken<OperationProvider> = { name: "repository.operations", version: "1.0.0" };
const mismatchToken: ServiceToken<OperationProvider> = { name: "mismatch.operations", version: "1.0.0" };
const provider = (token: ServiceToken<OperationProvider>, owner: string, prefix: string, list: OperationSpec[]) =>
  ({
    manifest: { version: "0.1.0", id: owner, requires: [], provides: [token] },
    setup: (ctx) => void ctx.provide(token, { owner, prefix, operations: list }),
  }) satisfies Plugin;
let writes = 0;
let reads = 0;
const task = [
  {
    ...spec("task.list", "read", "task.read", () => {
      reads += 1;
      return Promise.resolve({ items: ["task-1"] });
    }),
    inputSchema: entityInputs(useCaseSchema).update,
  } satisfies OperationSpec,
  spec("task.create", "write", "task.write", () => {
    writes += 1;
    return Promise.resolve({ id: "task-new" });
  }),
];
const adr = [spec("adr.list", "read", "adr.read", () => Promise.resolve({ items: ["adr-1"] }))];
const softwareSystem = [
  spec("software-system.list", "read", "software-system.read", () => Promise.resolve({ items: ["system-1"] })),
];
const repository = [spec("repository.list", "read", "repository.read", () => Promise.resolve({ items: ["repo-1"] }))];
const mismatch = [
  { ...spec("mismatch.list", "read", "software-system.read"), entityKind: "other.kind" } satisfies OperationSpec,
];
const permissions = ["task.read", "task.write", "software-system.read", "repository.read"];
const host = {
  current: () => ({
    principal: { id: "alice" },
    workspaceId: "ws-a",
    revision: "1",
    permissions,
    opaque: {},
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
  permissionsFor: (id: string) => (id === "cli" ? permissions : undefined),
};
const bindings = [
  { token: taskToken, owner: "task-owner", prefix: "task" },
  { token: adrToken, owner: "adr-owner", prefix: "adr" },
  { token: softwareSystemToken, owner: "software-system-owner", prefix: "software-system" },
  { token: repositoryToken, owner: "repository-owner", prefix: "repository" },
  { token: mismatchToken, owner: "mismatch-owner", prefix: "mismatch" },
];
const providerPlugins = [
  provider(taskToken, "task-owner", "task", task),
  provider(adrToken, "adr-owner", "adr", adr),
  provider(softwareSystemToken, "software-system-owner", "software-system", softwareSystem),
  provider(repositoryToken, "repository-owner", "repository", repository),
  provider(mismatchToken, "mismatch-owner", "mismatch", mismatch),
];
async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port ?? 0;
  await probe.stop(true);
  return port;
}
let kernel: ReturnType<typeof createKernel>;
let origin = "";
beforeAll(async () => {
  const port = await freePort();
  origin = `http://127.0.0.1:${String(port)}`;
  const webHost = {
    health: () => ({ live: true, ready: true }),
    plugins: () => [],
    port,
    origin,
    mcpScope: () => ({ workspaceId: "ws-a", revision: "1" }),
  };
  const validator = createContractValidator({ mode: "strict" });
  kernel = createKernel({
    interceptServiceCall: validator.interceptServiceCall,
    plugins: [
      storePlugin,
      createLocalAuth(),
      createMcp(),
      ...providerPlugins,
      createOperations({ host, providers: bindings, validator }),
      createWeb(webHost, [], false, true),
    ],
    grants: {
      "test-auth-store": { read: [], provide: [authStore] },
      "auth-local": { read: [authStore], provide: [auth, authOperations] },
      mcp: { read: [], provide: [mcp] },
      "task-owner": { read: [], provide: [taskToken] },
      "adr-owner": { read: [], provide: [adrToken] },
      "software-system-owner": { read: [], provide: [softwareSystemToken] },
      "repository-owner": { read: [], provide: [repositoryToken] },
      "mismatch-owner": { read: [], provide: [mismatchToken] },
      operations: {
        read: [taskToken, adrToken, softwareSystemToken, repositoryToken, mismatchToken],
        provide: [operations],
      },
      web: { read: [operations, auth, mcp], provide: [] },
    },
  });
  await kernel.start();
});
afterAll(() => kernel.stop());
const metadata = (host: string) => `Bearer resource_metadata="https://${host}/.well-known/oauth-protected-resource"`;
function activeGrant(): AuthGrant {
  if (!currentGrant) throw new Error("Missing test grant");
  return currentGrant;
}
const rpc = (method: string, params?: object, token: string | null = TOKEN, headers: Record<string, string> = {}) =>
  fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...headers,
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
type Result = { result?: { tools?: { name: string }[]; structuredContent?: unknown; isError?: boolean } };
const invoke = async (name: string, input: unknown = {}, token: string = TOKEN) => {
  const res = await rpc("tools/call", { name: "operations.invoke", arguments: { name, input } }, token);
  return { status: res.status, body: (await res.json()) as Result };
};

test("rejects missing and wrong bearer tokens with protected resource metadata", async () => {
  const expected = metadata(new URL(origin).host);
  for (const token of [null, `client.${"b".repeat(43)}`]) {
    const res = await rpc("tools/list", undefined, token);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(expected);
    expect(res.headers.get("cache-control")).toBe("no-store");
  }
  const basic = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: "Basic test",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  expect(basic.status).toBe(401);
  expect(basic.headers.get("www-authenticate")).toBe(expected);
});

test("rejects non-POST /mcp requests with 405", async () => {
  const res = await fetch(`${origin}/mcp`);
  expect(res.status).toBe(405);
  expect(res.headers.get("allow")).toBe("POST");
});

test("lists tools and calls scoped operations through MCP", async () => {
  const listed = await rpc("tools/list");
  expect(listed.status).toBe(200);
  const payload = (await listed.json()) as Result;
  const tools = payload.result?.tools?.map(({ name }) => name) ?? [];
  expect(tools).toContain("operations.list");
  expect(tools).toContain("operations.invoke");
  const visible = await rpc("tools/call", {
    name: "operations.list",
    arguments: { prefix: "task.", mode: "read", limit: 1 },
  });
  expect(((await visible.json()) as Result).result?.structuredContent).toEqual({ operations: ["task.list"] });
});

test("restricts client operations by grant actions and types", async () => {
  const allowed = await invoke("task.list", { id: "one", requestId: "one", patch: {} });
  expect(allowed.status).toBe(200);
  expect(allowed.body.result?.isError).toBeUndefined();
  expect(allowed.body.result?.structuredContent).toEqual({ items: ["task-1"] });
  expect((await invoke("task.create")).body.result?.isError).toBe(true);
  expect((await invoke("adr.list")).body.result?.isError).toBe(true);
  expect(writes).toBe(0);
});

test("allows registered entity types by MCP client grant and denies them without the right", async () => {
  const original = activeGrant();
  try {
    currentGrant = { ...original, actions: ["read"], types: ["test.software-system", "test.repository"] };
    const list = await rpc("tools/call", { name: "operations.list", arguments: {} });
    const payload = (await list.json()) as { result?: { structuredContent?: { operations: string[] } } };
    expect(payload.result?.structuredContent?.operations.sort()).toEqual(["repository.list", "software-system.list"]);
    expect((await invoke("software-system.list")).body.result?.isError).toBeUndefined();
    expect((await invoke("repository.list")).body.result?.isError).toBeUndefined();
    currentGrant = { ...original, actions: ["read"], types: ["test.task"] };
    expect((await invoke("software-system.list")).body.result?.isError).toBe(true);
    expect((await invoke("repository.list")).body.result?.isError).toBe(true);
  } finally {
    currentGrant = original;
  }
});
async function listedOperations(token: string): Promise<string[] | undefined> {
  const listed = await rpc("tools/call", { name: "operations.list", arguments: {} }, token);
  const payload = (await listed.json()) as { result?: { structuredContent?: { operations?: string[] } } };
  return payload.result?.structuredContent?.operations?.sort();
}
async function callError(token: string, name: string, input: unknown = {}): Promise<boolean | undefined> {
  return (await invoke(name, input, token)).body.result?.isError;
}
test("keeps already-issued short entity type grants for CLI and OAuth clients", async () => {
  const original = activeGrant();
  try {
    currentGrant = {
      ...original,
      actions: ["read"],
      types: ["task", "adr", "software-system", "repository", "mismatch", "template"],
    };
    for (const token of [TOKEN, OAUTH]) {
      expect(await listedOperations(token)).toEqual(["repository.list", "software-system.list", "task.list"]);
      expect(await callError(token, "task.list", { id: "one", requestId: "one", patch: {} })).toBeUndefined();
      for (const name of ["software-system.list", "repository.list"])
        expect(await callError(token, name)).toBeUndefined();
      expect(await callError(token, "adr.list")).toBe(true);
      expect(await callError(token, "mismatch.list")).toBe(true);
    }
  } finally {
    currentGrant = original;
  }
});
test("denies MCP operation whose prefix differs from registered entity kind", async () => {
  const original = activeGrant();
  try {
    currentGrant = { ...original, actions: ["read"], types: ["mismatch", "test.software-system"] };
    const listed = await rpc("tools/call", { name: "operations.list", arguments: {} });
    const payload = (await listed.json()) as { result?: { structuredContent?: { operations?: string[] } } };
    expect(payload.result?.structuredContent?.operations ?? []).not.toContain("mismatch.list");
    expect((await invoke("mismatch.list")).body.result?.isError).toBe(true);
  } finally {
    currentGrant = original;
  }
});

test("rejects extra input on an authorized strict MCP call before the handler", async () => {
  const before = reads;
  const rejected = await invoke("task.list", { id: "one", requestId: "one", patch: { unexpected: true } });
  expect(rejected.status).toBe(200);
  expect(rejected.body.result?.isError).toBe(true);
  expect(reads).toBe(before);
});

test("grants writes only within allowed actions and types", async () => {
  currentGrant = { ...activeGrant(), actions: ["read", "create"], types: ["test.task", "test.adr"] };
  const created = await invoke("task.create");
  expect(created.body.result?.structuredContent).toEqual({ id: "task-new" });
  expect(writes).toBe(1);
  expect((await invoke("adr.list")).body.result?.isError).toBe(true);
  currentGrant = { ...activeGrant(), actions: ["read"], types: ["test.task"] };
});

test("rejects revoked and expired client tokens", async () => {
  const valid = activeGrant();
  currentGrant = { ...valid, expiresAt: new Date(Date.now() - 1000).toISOString() };
  const expired = await rpc("tools/list");
  expect(expired.status).toBe(401);
  expect(expired.headers.get("www-authenticate")).toBe(metadata(new URL(origin).host));
  currentGrant = undefined;
  const revoked = await rpc("tools/list");
  expect(revoked.status).toBe(401);
  currentGrant = valid;
  expect((await rpc("tools/list")).status).toBe(200);
});

test("binds OAuth tokens to the configured canonical resource", async () => {
  const [host, valid] = [new URL(origin).host, activeGrant()];
  currentGrant = { ...valid, resource: `https://${host}/mcp` };
  expect((await rpc("tools/list", undefined, OAUTH)).status).toBe(200);
  currentGrant = { ...valid, resource: "https://other.example/mcp" };
  const wrong = await rpc("tools/list", undefined, OAUTH);
  expect(wrong.status).toBe(401);
  expect(wrong.headers.get("www-authenticate")).toBe(metadata(host));
  currentGrant = { ...valid, resource: "https://evil.example/mcp" };
  expect((await rpc("tools/list", undefined, OAUTH, { host: "evil.example" })).status).toBe(403);
  currentGrant = valid;
});

test("MCP advertises registry parameters and paginates permitted matching operations", async () => {
  const ops = {
    list: () => ["graph.text", "graph.show", "other.write"],
    describe: (name: string) =>
      name === "graph.text" || name === "graph.show"
        ? { name, owner: "graph", description: "Read indexed text", inputSchema: textSchema, mode: "read" as const }
        : undefined,
    invoke: () => Promise.resolve(null),
  };
  const { tools } = await listTools(ops);
  expect(tools.find(({ name }) => name === "madarch_text")).toEqual({
    name: "madarch_text",
    description: "Read indexed text",
    inputSchema: textSchema,
  });
  const signal = new AbortController().signal;
  const args = { prefix: "graph.", mode: "read", query: "indexed", limit: 1 };
  const page = await invokeTool(ops, "operations.list", args, signal);
  expect(page).toEqual({ operations: ["graph.show"], cursor: "graph.show" });
  expect(await invokeTool(ops, "operations.list", { ...args, cursor: "graph.show" }, signal)).toEqual({
    operations: ["graph.text"],
  });
});
