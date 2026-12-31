import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { entityReferencePolicy } from "../apps/madarch/src/entities.ts";
import {
  GRAPH_EVENTS,
  graph,
  graphStorage,
  type Justification,
  type Scope,
} from "../packages/contracts/graph/src/index.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
type McpService = { readonly http: { handle(request: Request, scopedOps: Operations): Promise<Response> } };
import type { OperationReceipt } from "../packages/contracts/operation-receipt/src/index.ts";
import {
  operations,
  operationWriteTransaction,
  type OperationContext,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityQuote, entityQuote } from "../plugins/entity/quote/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const T0 = "2026-01-01T00:00:00Z";
const SEVEN_COMMANDS = ["types", "search", "show", "text", "neighbors", "impact", "write"] as const;
const SCOPED_TYPES = ["doc.requirement", "doc.quote", "doc.statement"];
const CLI_ENTRY = join(import.meta.dir, "../apps/madarch/src/main.ts");
const MCP_HEADERS = { accept: "application/json, text/event-stream", "content-type": "application/json" };
const FULL_PERMS = [
  "graph.read",
  "graph.write",
  "requirement.read",
  "requirement.write",
  "quote.read",
  "quote.write",
  "statement.read",
  "statement.write",
];

type TypeEntry = { type: string; title: string };
type FieldMeta = { type?: string; nullable?: boolean; values?: string[] };
type TypeSchema = { key?: string[]; titleField?: string; fields?: string[]; fieldRules?: Record<string, FieldMeta> };
type TypeRelation = { relation: string; direction: "in" | "out"; targetTypes?: string[] };
type TypeDetail = {
  type: string;
  schema: TypeSchema;
  prerequisites: Array<{ relation: string; targetTypes: string[]; minCount: number; requiredWhen: string }>;
  relations: TypeRelation[];
  examples: { cli: string; mcp: { name: string; arguments: { type: string } } };
};
type ImpactStep = { from: string; relation: string; to: string; reversed: boolean };
type ImpactResult = {
  revision: string;
  items: Array<{ id: string; type: string; depth: number; path: ImpactStep[] }>;
};
type TokenEntry = { token: string; types: string[]; via: "cli" | "mcp"; graphId: string; active: boolean };
type CliRunResult = { exitCode: number; stdout: string; stderr: string; json?: unknown };
type McpJsonRpc = { result?: { tools?: { name: string }[]; structuredContent?: unknown; isError?: boolean } };

const resolveScope = (c: OperationContext): Scope => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});

function makeHost(perms: string[] = FULL_PERMS) {
  const state = { graphId: "ws-eval", subject: "agent", revision: "1", perms };
  const ctrl = new AbortController();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    host: {
      current: () => ({
        principal: { id: state.subject },
        workspaceId: state.graphId,
        revision: state.revision,
        permissions: state.perms,
        opaque: { graphId: state.graphId },
        signal: ctrl.signal,
      }),
      subscribe,
    },
    onAccessChange: subscribe,
    setGraph(graphId: string) {
      state.graphId = graphId;
      for (const listener of [...listeners]) listener();
    },
  };
}

const PILOT_ENTITIES = [
  ["requirement", entityRequirement, createEntityRequirement],
  ["quote", entityQuote, createEntityQuote],
  ["statement", entityStatement, createEntityStatement],
] as const;

function buildGrants(entityPlugins: readonly Plugin[]) {
  return {
    "graph-storage-memory": { read: [], provide: [graphStorage] },
    "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    "graph-operations": { read: [graph], provide: [graphOperations, operationWriteTransaction] },
    ...Object.fromEntries(
      entityPlugins.map(({ manifest }) => [manifest.id, { read: [graph], provide: manifest.provides }]),
    ),
    operations: { read: [graphOperations, ...PILOT_ENTITIES.map(([, token]) => token)], provide: [operations] },
    mcp: { read: [], provide: [mcp] },
  };
}

function makeEvalStack(host: ReturnType<typeof makeHost>) {
  const audit: OperationReceipt[] = [];
  const scopeFor = (context: OperationContext) => ({
    ...resolveScope(context),
    ...(context.audit && { audit: context.audit }),
  });
  const entityPlugins = PILOT_ENTITIES.map(([, , create]) => create({ resolveScope: scopeFor }));
  const ops = createOperations({
    validator: createContractValidator(),
    host: host.host,
    providers: [
      { token: graphOperations, owner: "graph-operations", prefix: "graph" },
      ...PILOT_ENTITIES.map(([prefix, token]) => ({ token, owner: prefix, prefix })),
    ],
    onReceipt: { append: (receipt: OperationReceipt) => void audit.push(receipt) },
  });
  const kernel = createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage(),
      createGraph(undefined, entityReferencePolicy),
      createMcp(),
      createGraphOperations({ resolveScope: scopeFor, onAccessChange: host.onAccessChange, atomicWrites: true }),
      ...entityPlugins,
      ops,
    ],
    grants: buildGrants(entityPlugins),
  });
  return { kernel, audit };
}

function buildGrant(entry: TokenEntry) {
  return {
    principalId: "agent",
    grantId: `eval-${entry.token}`,
    workspaceId: entry.graphId,
    revision: "1",
    types: entry.types,
    actions: ["create", "update", "read"],
    via: entry.via,
    live: () => entry.active,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("authorization");
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
}

async function handleApiRoute(
  request: Request,
  url: URL,
  clientOps: Operations,
  onCall: (name: string) => void,
): Promise<Response> {
  if (url.pathname === "/api/operations") {
    const names = [...clientOps.list()];
    return jsonResponse(
      url.searchParams.get("include") === "descriptors" ? names.map((name) => clientOps.describe(name)) : names,
    );
  }
  if (url.pathname === "/api/operations/invoke" && request.method === "POST") {
    const name = url.searchParams.get("name") ?? "";
    const input = (await request.json()) as unknown;
    onCall(name);
    return jsonResponse({ value: await clientOps.invoke(name, input, request.signal) });
  }
  return new Response("Not Found", { status: 404 });
}

function startEvalServer(ops: Operations, mcpService: McpService, tokens: Map<string, TokenEntry>) {
  const calls: string[] = [];
  const mcpCalls: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/health") return jsonResponse({ live: true, ready: true });
      const token = bearerToken(request);
      const entry = token ? tokens.get(token) : undefined;
      if (!entry?.active) return jsonResponse({ error: "Unauthorized" }, 401);
      const clientOps = ops.forClient?.(buildGrant(entry));
      if (!clientOps) return jsonResponse({ error: "Client grants unavailable" }, 500);
      if (url.pathname === "/mcp") {
        mcpCalls.push(url.pathname);
        return mcpService.http.handle(request, clientOps);
      }
      return handleApiRoute(request, url, clientOps, (name) => void calls.push(name));
    },
  });
  return { origin: `http://127.0.0.1:${String(server.port)}`, calls, mcpCalls, stop: () => void server.stop(true) };
}

function makeCliProfileEnv(origin: string, token: string): { env: NodeJS.ProcessEnv; cleanup: () => void } {
  const home = mkdtempSync(join(tmpdir(), "madarch-eval-"));
  const dir = join(home, "madarch", "cli-profiles");
  mkdirSync(dir, { recursive: true });
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
  writeFileSync(join(dir, "active.json"), JSON.stringify({ origin, token, expiresAt }));
  return {
    env: { ...process.env, XDG_CONFIG_HOME: home },
    cleanup: () => {
      rmSync(home, { recursive: true, force: true });
    },
  };
}

async function execCli(args: readonly string[], env: NodeJS.ProcessEnv): Promise<CliRunResult> {
  const proc = Bun.spawn([process.execPath, CLI_ENTRY, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const trimmed = stdout.trim();
  let json: unknown;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) json = JSON.parse(trimmed) as unknown;
  return { exitCode, stdout: trimmed, stderr: stderr.trim(), json };
}

async function mcpRpc(
  origin: string,
  token: string,
  method: string,
  params?: object,
): Promise<{ status: number; body: McpJsonRpc }> {
  const res = await fetch(`${origin}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: res.status, body: (await res.json()) as McpJsonRpc };
}

async function mcpCall(origin: string, token: string, name: string, args: object): Promise<unknown> {
  const { status, body } = await mcpRpc(origin, token, "tools/call", { name, arguments: args });
  assert.equal(status, 200);
  assert.notEqual(body.result?.isError, true, `MCP tool ${name} failed: ${JSON.stringify(body)}`);
  return body.result?.structuredContent;
}

function requiredFieldNames(rules: Record<string, FieldMeta>) {
  return new Set(
    Object.entries(rules)
      .filter(([, meta]) => !meta.nullable)
      .map(([name]) => name),
  );
}

function findHasStatement(detail: TypeDetail) {
  const hasStatement = detail.relations.find((rel) => rel.direction === "out" && rel.relation === "has-statement");
  assert.ok(hasStatement, "types requirement must advertise outgoing has-statement relation");
  // graph.types reads endpoints, not relations.exact, so targetTypes may be absent for has-statement today.
  return { relation: hasStatement.relation, statementTarget: hasStatement.targetTypes?.[0] ?? "statement" };
}

function readDiscoveryContract(detail: TypeDetail) {
  const rules = detail.schema.fieldRules ?? {};
  const required = requiredFieldNames(rules);
  const keyField = detail.schema.key?.[0];
  const titleField = detail.schema.titleField;
  assert.ok(keyField && required.has(keyField), `types ${detail.type} must expose non-nullable key field`);
  assert.ok(titleField && required.has(titleField), `types ${detail.type} must expose non-nullable titleField`);
  const initialStatus = rules.status?.values?.[0];
  assert.ok(initialStatus, `types ${detail.type} must expose status.values`);
  return { keyField, titleField, initialStatus, ...findHasStatement(detail) };
}

function buildStatementWrite(identifier: string, statementText: string, statementTarget: string, titleField: string) {
  return {
    type: statementTarget,
    action: "create",
    label: "proof",
    binding: { target: "fr", field: titleField, id: titleField },
    input: {
      name: `${identifier.toLowerCase()}-proof`,
      page: "requirements",
      order: 0,
      text: statementText,
      language: "en",
      author: "agent",
      authorKind: "agent",
      availability: "available",
      support: "unverified",
      acceptance: "proposed",
      freshness: "fresh",
    },
  };
}

const linkEntry = (type: string, fromId: string, toId: string, relationType: string, evidence: string) => ({
  type,
  action: "relation.link",
  input: { fromId, toId, relationType, evidence },
});

function buildWriteBatchFromDiscovery(
  detail: TypeDetail,
  identifier: string,
  statementText: string,
  quoteText: string,
) {
  const { keyField, titleField, initialStatus, relation, statementTarget } = readDiscoveryContract(detail);
  const proofRef = `@local:proof:${statementTarget}`;
  return [
    {
      type: "quote",
      action: "create",
      label: "quote",
      input: { text: quoteText, author: "Product Owner", context: "Interview" },
    },
    buildStatementWrite(identifier, statementText, statementTarget, titleField),
    linkEntry(statementTarget, proofRef, "@local:quote:quote", "grounded-in", "quote"),
    {
      type: detail.type,
      action: "create",
      label: "fr",
      input: { [keyField]: identifier, [titleField]: statementText, status: initialStatus, evidence: proofRef },
    },
    linkEntry(detail.type, `@local:fr:${detail.type}`, proofRef, relation, proofRef),
  ];
}

function parseCliExample(example: string): string[] {
  assert.ok(example.startsWith("madarch "), `Expected CLI example to start with 'madarch ': ${example}`);
  return example.slice("madarch ".length).trim().split(/\s+/);
}

async function withEvalServer(
  run: (ctx: {
    origin: string;
    calls: string[];
    mcpCalls: string[];
    tokens: Map<string, TokenEntry>;
    host: ReturnType<typeof makeHost>;
    audit: OperationReceipt[];
    kernel: ReturnType<typeof createKernel>;
  }) => Promise<void>,
) {
  const host = makeHost();
  const { kernel, audit } = makeEvalStack(host);
  await kernel.start();
  const tokens = new Map<string, TokenEntry>();
  let server: ReturnType<typeof startEvalServer> | undefined;
  try {
    const ops = await kernel.use(operations, (service) => Promise.resolve(service));
    const mcpService = await kernel.use(mcp, (service) => Promise.resolve(service));
    server = startEvalServer(ops, mcpService, tokens);
    await run({ origin: server.origin, calls: server.calls, mcpCalls: server.mcpCalls, tokens, host, audit, kernel });
  } finally {
    server?.stop();
    await kernel.stop();
  }
}

async function assertEvidenceChain(
  frId: string,
  expectedQuote: string,
  read: (tool: string, args: object) => Promise<unknown>,
) {
  const search = (await read("search", { query: frId, type: "requirement" })) as { items: Array<{ id: string }> };
  assert.equal(search.items.length, 1);
  const shown = (await read("show", { id: frId })) as { status: string; id: string };
  assert.equal(shown.status, "found");
  const text = (await read("text", { id: frId, field: "statement" })) as {
    text: string;
    fragments: Array<{ field: string; digest: string }>;
  };
  const firstFragment = text.fragments[0];
  assert.ok(firstFragment && firstFragment.field === "statement" && firstFragment.digest.length > 0);
  const frNeighbors = (await read("neighbors", { id: frId, direction: "out" })) as {
    items: Array<{ relationType: string; toId: string }>;
  };
  const statementEdge = frNeighbors.items.find((edge) => edge.relationType === "has-statement");
  assert.ok(statementEdge, "Expected requirement -> has-statement -> statement");
  const stmtNeighbors = (await read("neighbors", { id: statementEdge.toId, direction: "out" })) as {
    items: Array<{ relationType: string; toId: string }>;
  };
  const quoteEdge = stmtNeighbors.items.find((edge) => edge.relationType === "grounded-in");
  assert.ok(quoteEdge, "Expected statement -> grounded-in -> quote");
  const quoteShow = (await read("show", { id: quoteEdge.toId })) as { fields: { text: string } };
  assert.equal(quoteShow.fields.text, expectedQuote);
}

void test("eval: public CLI binary and MCP HTTP expose all 7 symmetric commands", async () => {
  await withEvalServer(async ({ origin, tokens }) => {
    tokens.set("cli-ok", { token: "cli-ok", types: SCOPED_TYPES, via: "cli", graphId: "ws-eval", active: true });
    tokens.set("mcp-ok", { token: "mcp-ok", types: SCOPED_TYPES, via: "mcp", graphId: "ws-eval", active: true });
    const init = await mcpRpc(origin, "mcp-ok", "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "eval-agent", version: "1.0.0" },
    });
    assert.equal(init.status, 200);
    const listed = await mcpRpc(origin, "mcp-ok", "tools/list");
    assert.equal(listed.status, 200);
    assert.deepEqual(
      listed.body.result?.tools?.map((tool) => tool.name),
      SEVEN_COMMANDS.map((name) => `madarch_${name}`),
    );
    const profile = makeCliProfileEnv(origin, "cli-ok");
    try {
      const help = await execCli(["--help"], profile.env);
      assert.equal(help.exitCode, 0);
      for (const name of SEVEN_COMMANDS) assert.match(help.stdout, new RegExp(`\\b${name}\\b`));
    } finally {
      profile.cleanup();
    }
  });
});

function cliReadArgs(tool: string, args: object): string[] {
  if (tool === "search") return ["search", (args as { query: string }).query, "--type", "requirement", "--json"];
  if (tool === "text") return ["text", (args as { id: string }).id, "--field", "statement", "--json"];
  if (tool === "neighbors") return ["neighbors", (args as { id: string }).id, "--direction", "out", "--json"];
  return ["show", (args as { id: string }).id, "--json"];
}

async function runCliCreateAndVerify(origin: string, calls: string[], tokens: Map<string, TokenEntry>) {
  const quoteText = "Every accepted write must leave an audit receipt";
  tokens.set("cli-scoped", { token: "cli-scoped", types: SCOPED_TYPES, via: "cli", graphId: "ws-eval", active: true });
  tokens.set("cli-reader", { token: "cli-reader", types: ["*"], via: "cli", graphId: "ws-eval", active: true });
  const profile = makeCliProfileEnv(origin, "cli-scoped");
  const reader = makeCliProfileEnv(origin, "cli-reader");
  try {
    calls.length = 0;
    const found = await execCli(["types", "--query", "requirement", "--json"], profile.env);
    assert.equal(found.exitCode, 0);
    assert.ok((found.json as { types: TypeEntry[] }).types.some((entry) => entry.type === "requirement"));
    const detailRes = await execCli(["types", "requirement", "--json"], profile.env);
    assert.equal(detailRes.exitCode, 0);
    const batch = buildWriteBatchFromDiscovery(
      detailRes.json as TypeDetail,
      "FR-101",
      "Audit trail records writes",
      quoteText,
    );
    const written = await execCli(
      ["write", "--key", "eval-cli-fr", "--writes", JSON.stringify(batch), "--json"],
      profile.env,
    );
    assert.equal(written.exitCode, 0);
    assert.deepEqual(written.json, { outcome: "committed", written: true, replayed: false });
    assert.ok(calls.length <= 3, `Expected <= 3 CLI invocations, got ${String(calls.length)}: ${calls.join(", ")}`);
    const cliRead = async (tool: string, args: object) => {
      const res = await execCli(cliReadArgs(tool, args), reader.env);
      assert.equal(res.exitCode, 0);
      return res.json;
    };
    await assertEvidenceChain("FR-101", quoteText, cliRead);
    const scopedRead = await execCli(["show", "FR-101", "--json"], profile.env);
    assert.equal((scopedRead.json as { status: string }).status, "unknown");
  } finally {
    profile.cleanup();
    reader.cleanup();
  }
}

async function runMcpCreateAndVerify(
  origin: string,
  mcpCalls: string[],
  tokens: Map<string, TokenEntry>,
  host: ReturnType<typeof makeHost>,
) {
  host.setGraph("ws-eval-mcp");
  const quoteText = "Either quote and requirement both commit or neither does";
  tokens.set("mcp-scoped", {
    token: "mcp-scoped",
    types: SCOPED_TYPES,
    via: "mcp",
    graphId: "ws-eval-mcp",
    active: true,
  });
  tokens.set("mcp-reader", { token: "mcp-reader", types: ["*"], via: "mcp", graphId: "ws-eval-mcp", active: true });
  mcpCalls.length = 0;
  const found = (await mcpCall(origin, "mcp-scoped", "madarch_types", { query: "requirement" })) as {
    types: TypeEntry[];
  };
  assert.ok(found.types.some((entry) => entry.type === "requirement"));
  const detail = (await mcpCall(origin, "mcp-scoped", "madarch_types", { type: "requirement" })) as TypeDetail;
  const batch = buildWriteBatchFromDiscovery(detail, "FR-202", "MCP writes stay atomic", quoteText);
  const written = await mcpCall(origin, "mcp-scoped", "madarch_write", { key: "eval-mcp-fr", writes: batch });
  assert.deepEqual(written, { outcome: "committed", written: true, replayed: false });
  assert.ok(mcpCalls.length <= 3, `Expected <= 3 MCP calls, got ${String(mcpCalls.length)}`);
  await assertEvidenceChain("FR-202", quoteText, (tool, args) =>
    mcpCall(origin, "mcp-reader", `madarch_${tool}`, args),
  );
}

void test(
  "eval: clean agent discovers schema, writes grounded FR in <= 3 calls, verifies chain on CLI & MCP",
  { timeout: 30_000 },
  async () => {
    await withEvalServer(async ({ origin, calls, mcpCalls, tokens, host, audit }) => {
      await runCliCreateAndVerify(origin, calls, tokens);
      await runMcpCreateAndVerify(origin, mcpCalls, tokens, host);
      assert.ok(audit.some((receipt) => receipt.operation === "graph.write" && receipt.audit?.via === "cli"));
      assert.ok(audit.some((receipt) => receipt.operation === "graph.write" && receipt.audit?.via === "mcp"));
    });
  },
);

function contractTestGraph(): Justification[] {
  return [
    {
      id: "n-contract",
      fact: { kind: "node", value: { id: "contract.write", entityType: "contract" } },
      validFrom: T0,
    },
    { id: "n-service", fact: { kind: "node", value: { id: "svc.graph-ops", entityType: "service" } }, validFrom: T0 },
    { id: "n-test", fact: { kind: "node", value: { id: "test.write-eval", entityType: "test" } }, validFrom: T0 },
    {
      id: "e-impl",
      fact: {
        kind: "edge",
        value: { id: "e-impl", fromId: "contract.write", toId: "svc.graph-ops", relationType: "implemented-by" },
      },
      validFrom: T0,
    },
    {
      id: "e-verify",
      fact: {
        kind: "edge",
        value: { id: "e-verify", fromId: "svc.graph-ops", toId: "test.write-eval", relationType: "verified-by" },
      },
      validFrom: T0,
    },
  ];
}

void test("eval: impact returns explaining path from contract to verifying test on CLI & MCP HTTP", async () => {
  await withEvalServer(async ({ origin, tokens, kernel }) => {
    await kernel.use(graphStorage, async (storage) => {
      const outcome = await storage.transaction(
        { graphId: "ws-eval", subject: "agent", revision: "1" },
        new AbortController().signal,
        (tx) => tx.upsert(contractTestGraph()),
      );
      assert.equal(outcome.outcome, "committed");
    });
    tokens.set("cli-imp", { token: "cli-imp", types: ["*"], via: "cli", graphId: "ws-eval", active: true });
    tokens.set("mcp-imp", { token: "mcp-imp", types: ["*"], via: "mcp", graphId: "ws-eval", active: true });
    const profile = makeCliProfileEnv(origin, "cli-imp");
    try {
      const cliRes = await execCli(["impact", "contract.write", "--to", "test.write-eval", "--json"], profile.env);
      assert.equal(cliRes.exitCode, 0);
      const cliImpact = cliRes.json as ImpactResult;
      const mcpImpact = (await mcpCall(origin, "mcp-imp", "madarch_impact", {
        id: "contract.write",
        to: "test.write-eval",
      })) as ImpactResult;
      assert.deepEqual(cliImpact, mcpImpact);
      const firstHit = cliImpact.items[0];
      assert.ok(firstHit && firstHit.id === "test.write-eval" && firstHit.depth === 2);
      assert.deepEqual(firstHit.path, [
        { from: "contract.write", relation: "implemented-by", to: "svc.graph-ops", reversed: false },
        { from: "svc.graph-ops", relation: "verified-by", to: "test.write-eval", reversed: false },
      ]);
      const shallow = await execCli(
        ["impact", "contract.write", "--to", "test.write-eval", "--depth", "1", "--json"],
        profile.env,
      );
      assert.equal(shallow.exitCode, 0);
      assert.deepEqual((shallow.json as ImpactResult).items, []);
    } finally {
      profile.cleanup();
    }
  });
});

void test(
  "eval: copy/paste examples from types execute through CLI binary and MCP HTTP",
  { timeout: 30_000 },
  async () => {
    await withEvalServer(async ({ origin, tokens }) => {
      tokens.set("cli-ex", { token: "cli-ex", types: SCOPED_TYPES, via: "cli", graphId: "ws-eval", active: true });
      tokens.set("mcp-ex", { token: "mcp-ex", types: SCOPED_TYPES, via: "mcp", graphId: "ws-eval", active: true });
      const profile = makeCliProfileEnv(origin, "cli-ex");
      try {
        const catalog = (await execCli(["types", "--json"], profile.env)).json as { types: TypeEntry[] };
        assert.deepEqual(
          catalog.types.map((entry) => entry.type),
          ["quote", "requirement", "statement"],
        );
        for (const { type } of catalog.types) {
          const described = (await execCli(["types", type, "--json"], profile.env)).json as TypeDetail;
          const cliReplay = await execCli(parseCliExample(described.examples.cli), profile.env);
          assert.equal(cliReplay.exitCode, 0);
          const mcpReplay = await mcpCall(
            origin,
            "mcp-ex",
            described.examples.mcp.name,
            described.examples.mcp.arguments,
          );
          assert.deepEqual(cliReplay.json, described);
          assert.deepEqual(mcpReplay, described);
        }
      } finally {
        profile.cleanup();
      }
    });
  },
);

async function assertNarrowedAndRevoked(
  origin: string,
  env: NodeJS.ProcessEnv,
  cliEntry: TokenEntry,
  mcpEntry: TokenEntry,
) {
  cliEntry.types = ["doc.requirement"];
  mcpEntry.types = ["doc.requirement"];
  const expected = {
    status: "unavailable",
    hint: { code: "check_grant", commands: ["madarch connect", "madarch connect-mcp"] },
  };
  const narrowed = await execCli(["types", "quote", "--json"], env);
  assert.deepEqual(narrowed.json, expected);
  for (const key of ["schema", "prerequisites", "relations", "examples"]) {
    assert.equal(Object.hasOwn(narrowed.json as object, key), false);
  }
  assert.deepEqual(await mcpCall(origin, mcpEntry.token, "madarch_types", { type: "quote" }), expected);
  cliEntry.active = false;
  mcpEntry.active = false;
  const revokedCli = await execCli(["types", "--json"], env);
  assert.notEqual(revokedCli.exitCode, 0);
  assert.match(revokedCli.stdout + revokedCli.stderr, /madarch connect/);
  assert.equal((await mcpRpc(origin, mcpEntry.token, "tools/list")).status, 401);
}

async function assertStaleGrantTransitions(origin: string, tokens: Map<string, TokenEntry>) {
  const cliEntry: TokenEntry = {
    token: "cli-stale",
    types: SCOPED_TYPES,
    via: "cli",
    graphId: "ws-eval",
    active: true,
  };
  const mcpEntry: TokenEntry = {
    token: "mcp-stale",
    types: SCOPED_TYPES,
    via: "mcp",
    graphId: "ws-eval",
    active: true,
  };
  tokens.set(cliEntry.token, cliEntry);
  tokens.set(mcpEntry.token, mcpEntry);
  const profile = makeCliProfileEnv(origin, cliEntry.token);
  try {
    const before = await execCli(["types", "quote", "--json"], profile.env);
    assert.equal(before.exitCode, 0);
    assert.equal((before.json as TypeDetail).type, "quote");
    await assertNarrowedAndRevoked(origin, profile.env, cliEntry, mcpEntry);
  } finally {
    profile.cleanup();
  }
}

void test(
  "eval: narrow grant returns check_grant without leak and revoked token demands reconnect",
  { timeout: 30_000 },
  async () => {
    await withEvalServer(({ origin, tokens }) => assertStaleGrantTransitions(origin, tokens));
  },
);
