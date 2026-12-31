import assert from "node:assert/strict";
import { test } from "node:test";
import {
  GRAPH_EVENTS,
  graph,
  graphStorage,
  type ApplyOutcome,
  type GraphStorage,
  type GraphTransaction,
  type Justification,
  type Scope,
} from "../packages/contracts/graph/src/index.ts";
import { mcp } from "../packages/contracts/mcp/src/index.ts";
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
import { entityReferencePolicy } from "../apps/madarch/src/entities.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityQuote, entityQuote } from "../plugins/entity/quote/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";
import { createMcp } from "../plugins/interface/mcp/src/index.ts";
import { invokeTool, listTools } from "../plugins/interface/mcp/src/tools.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";

const T0 = "2026-01-01T00:00:00Z";
const SEVEN_COMMANDS = ["types", "search", "show", "text", "neighbors", "impact", "write"] as const;
const SCOPED_TYPES = ["doc.requirement", "doc.quote", "doc.statement"];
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
type TypeDetail = {
  type: string;
  schema: Record<string, unknown>;
  prerequisites: Array<{ relation: string; targetTypes: string[]; minCount: number; requiredWhen: string }>;
  relations: Array<{ relation: string; direction: "in" | "out"; targetTypes?: string[] }>;
  examples: { cli: string; mcp: { name: string; arguments: { type: string } } };
};
type ImpactStep = { from: string; relation: string; to: string; reversed: boolean };
type ImpactResult = {
  revision: string;
  countsByDepth: Record<string, number>;
  countsByType: Record<string, number>;
  items: Array<{ id: string; type: string; depth: number; path: ImpactStep[] }>;
};
type RowMap = Map<string, Justification>;
type ReceiptMap = Map<string, string>;

const resolveScope = (c: OperationContext): Scope => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});

function mergeMap<V>(target: Map<string, Map<string, V>>, id: string, pending: Map<string, V>) {
  if (!pending.size) return;
  const inner = target.get(id) ?? new Map<string, V>();
  target.set(id, inner);
  for (const [k, v] of pending) inner.set(k, v);
}

function makeTx(
  cRows: RowMap | undefined,
  cRecs: ReceiptMap | undefined,
  pRows: RowMap,
  pRecs: ReceiptMap,
): GraphTransaction {
  return {
    read: () => Promise.resolve([...new Map([...(cRows ?? []), ...pRows]).values()]),
    liveEdges: (id) =>
      Promise.resolve(
        [...new Map([...(cRows ?? []), ...pRows]).values()].filter(({ fact, revokedAt }) => {
          const edge = fact as { kind?: string; value?: { fromId?: string; toId?: string } };
          return !revokedAt && edge.kind === "edge" && (edge.value?.fromId === id || edge.value?.toId === id);
        }),
      ),
    getByIds: (ids) =>
      Promise.resolve(
        ids.flatMap((id) => {
          const entry = pRows.get(id) ?? cRows?.get(id);
          return entry ? [entry] : [];
        }),
      ),
    upsert: (items) => {
      for (const item of items) pRows.set(item.id, item);
      return Promise.resolve();
    },
    receipt: (id) => Promise.resolve(pRecs.get(id) ?? cRecs?.get(id)),
    record: (id, payload) => {
      pRecs.set(id, payload);
      return Promise.resolve();
    },
  };
}

function matchesNode(
  fact: unknown,
  type: string | undefined,
  fields: readonly { field: string; value: unknown }[] | undefined,
): boolean {
  const { kind, value } = fact as { kind: string; value: Record<string, unknown> };
  return (
    kind === "node" &&
    (type === undefined || type === value.entityType) &&
    (fields ?? []).every(({ field, value: expected }) => value[field] === expected)
  );
}

function createMemoryStorage(): GraphStorage {
  const rows = new Map<string, RowMap>();
  const receipts = new Map<string, ReceiptMap>();
  return {
    async transaction(scope, signal, work): Promise<ApplyOutcome> {
      const pRows: RowMap = new Map();
      const pRecs: ReceiptMap = new Map();
      await work(makeTx(rows.get(scope.graphId), receipts.get(scope.graphId), pRows, pRecs));
      if (signal.aborted) return { outcome: "rolled_back" };
      mergeMap(rows, scope.graphId, pRows);
      mergeMap(receipts, scope.graphId, pRecs);
      return { outcome: "committed" };
    },
    getByIds: (scope, ids) =>
      Promise.resolve(ids.map((id) => rows.get(scope.graphId)?.get(id)).filter((row) => row !== undefined)),
    readNodes: (scope, type, signal, fields) => {
      signal.throwIfAborted();
      return Promise.resolve(
        [...(rows.get(scope.graphId)?.values() ?? [])].filter(({ fact }) => matchesNode(fact, type, fields)),
      );
    },
    readEdges: (scope, id) =>
      Promise.resolve(
        [...(rows.get(scope.graphId)?.values() ?? [])].filter(({ fact }) => {
          const edge = fact as { kind: string; value: { fromId?: string; toId?: string } };
          return edge.kind === "edge" && (edge.value.fromId === id || edge.value.toId === id);
        }),
      ),
    read: (scope, signal) => {
      signal.throwIfAborted();
      return Promise.resolve([...(rows.get(scope.graphId)?.values() ?? [])]);
    },
  };
}

function makeHost(perms: string[] = FULL_PERMS) {
  const state = { graphId: "ws-eval", subject: "agent", revision: "1", perms };
  const ctrl = new AbortController();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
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

const makeGrant = (types: string[], via: "cli" | "mcp", graphId = "ws-eval") => ({
  principalId: "agent",
  grantId: `eval-${via}-${graphId}`,
  workspaceId: graphId,
  revision: "1",
  types,
  actions: ["create", "update", "read"],
  via,
  live: () => true,
});

const PILOT_ENTITIES = [
  ["requirement", entityRequirement, createEntityRequirement],
  ["quote", entityQuote, createEntityQuote],
  ["statement", entityStatement, createEntityStatement],
] as const;

function buildGrants(entityPlugins: readonly Plugin[]) {
  return {
    "graph-storage-eval": { read: [], provide: [graphStorage] },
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
  const storagePlugin: Plugin = {
    manifest: { version: "0.1.0", id: "graph-storage-eval", requires: [], provides: [graphStorage] },
    setup: (ctx) => void ctx.provide(graphStorage, createMemoryStorage()),
  };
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
      storagePlugin,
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

function buildStatementWrite(identifier: string, statementText: string) {
  return {
    type: "statement",
    action: "create",
    label: "proof",
    binding: { target: "fr", field: "statement", id: "statement" },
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

function buildGroundedFrBatch(identifier: string, statementText: string, quoteText: string) {
  return [
    {
      type: "quote",
      action: "create",
      label: "quote",
      input: { text: quoteText, author: "Product Owner", context: "Discovery interview" },
    },
    buildStatementWrite(identifier, statementText),
    {
      type: "statement",
      action: "relation.link",
      input: {
        fromId: "@local:proof:statement",
        toId: "@local:quote:quote",
        relationType: "grounded-in",
        evidence: "quote",
      },
    },
    {
      type: "requirement",
      action: "create",
      label: "fr",
      input: { identifier, statement: statementText, status: "draft", evidence: "@local:proof:statement" },
    },
    {
      type: "requirement",
      action: "relation.link",
      input: {
        fromId: "@local:fr:requirement",
        toId: "@local:proof:statement",
        relationType: "has-statement",
        evidence: "@local:proof:statement",
      },
    },
  ];
}

function countCalls(ops: Operations): { ops: Operations; count: () => number } {
  let calls = 0;
  return {
    count: () => calls,
    ops: {
      list: () => ops.list(),
      describe: (name) => ops.describe(name),
      invoke: (name, input, signal) => {
        calls += 1;
        return ops.invoke(name, input, signal);
      },
    },
  };
}

function requireClient(ops: Operations, grant: ReturnType<typeof makeGrant>): Operations {
  const client = ops.forClient?.(grant);
  assert.ok(client, "Expected operations.forClient to be available");
  return client;
}

function parseCliExample(example: string): string[] {
  assert.ok(example.startsWith("madarch "), `Expected CLI example to start with 'madarch ': ${example}`);
  return example.slice("madarch ".length).trim().split(/\s+/);
}

async function withEvalOps(
  run: (ops: Operations, host: ReturnType<typeof makeHost>, audit: OperationReceipt[]) => Promise<void>,
) {
  const host = makeHost();
  const { kernel, audit } = makeEvalStack(host);
  await kernel.start();
  try {
    await kernel.use(operations, (ops) => run(ops, host, audit));
  } finally {
    await kernel.stop();
  }
}

async function runCliFrFlow(ops: Operations) {
  const cli = countCalls(requireClient(ops, makeGrant(SCOPED_TYPES, "cli")));
  const found = await runCli(["types", "--query", "requirement", "--json"], { operations: cli.ops });
  assert.equal(found.exitCode, 0);
  assert.ok((found.output as { types: TypeEntry[] }).types.some((entry) => entry.type === "requirement"));
  const detail = await runCli(["types", "requirement", "--json"], { operations: cli.ops });
  assert.equal(detail.exitCode, 0);
  assert.equal((detail.output as TypeDetail).type, "requirement");
  const batch = buildGroundedFrBatch(
    "FR-101",
    "Audit trail records every accepted write",
    "Every accepted write must leave an audit receipt",
  );
  const written = await runCli(["write", "--key", "eval-cli-fr", "--writes", JSON.stringify(batch), "--json"], {
    operations: cli.ops,
  });
  assert.equal(written.exitCode, 0);
  assert.deepEqual(written.output, { outcome: "committed", written: true, replayed: false });
  assert.ok(cli.count() <= 3, `Expected <= 3 CLI calls, got ${String(cli.count())}`);
}

async function verifyCreatedFrReads(reader: Operations) {
  const searchRes = await runCli(["search", "FR-101", "--type", "requirement", "--json"], { operations: reader });
  assert.equal(searchRes.exitCode, 0);
  assert.equal((searchRes.output as { items: Array<{ id: string }> }).items.length, 1);
  const showRes = await runCli(["show", "FR-101", "--json"], { operations: reader });
  assert.equal(showRes.exitCode, 0);
  assert.equal((showRes.output as { status: string }).status, "found");
  const textRes = await runCli(["text", "FR-101", "--field", "statement", "--json"], { operations: reader });
  assert.equal(textRes.exitCode, 0);
  const textPayload = textRes.output as { text: string; fragments: Array<{ field: string; digest: string }> };
  assert.equal(textPayload.text, "Audit trail records every accepted write");
  const firstFragment = textPayload.fragments[0];
  assert.ok(firstFragment, "Expected statement fragment metadata");
  assert.equal(firstFragment.field, "statement");
  assert.ok(firstFragment.digest.length > 0);
  const neighborsRes = await runCli(["neighbors", "FR-101", "--json"], { operations: reader });
  assert.equal(neighborsRes.exitCode, 0);
  assert.ok(
    (neighborsRes.output as { items: Array<{ relationType: string }> }).items.some(
      (e) => e.relationType === "has-statement",
    ),
  );
}

async function runMcpFrFlow(ops: Operations, host: ReturnType<typeof makeHost>) {
  host.setGraph("ws-eval-mcp");
  const signal = new AbortController().signal;
  const mcpClient = countCalls(requireClient(ops, makeGrant(SCOPED_TYPES, "mcp", "ws-eval-mcp")));
  const found = (await invokeTool(mcpClient.ops, "madarch_types", { query: "requirement" }, signal)) as {
    types: TypeEntry[];
  };
  assert.ok(found.types.some((entry) => entry.type === "requirement"));
  const detail = (await invokeTool(mcpClient.ops, "madarch_types", { type: "requirement" }, signal)) as TypeDetail;
  assert.equal(detail.type, "requirement");
  const batch = buildGroundedFrBatch(
    "FR-202",
    "MCP writes remain atomic with grounding quote",
    "Either quote and requirement both commit or neither does",
  );
  const written = await invokeTool(mcpClient.ops, "madarch_write", { key: "eval-mcp-fr", writes: batch }, signal);
  assert.deepEqual(written, { outcome: "committed", written: true, replayed: false });
  assert.ok(mcpClient.count() <= 3, `Expected <= 3 MCP calls, got ${String(mcpClient.count())}`);
}

void test("eval: clean agent discovers all 7 symmetric CLI/MCP commands", async () => {
  await withEvalOps(async (ops) => {
    const cli = requireClient(ops, makeGrant(SCOPED_TYPES, "cli"));
    const mcpOps = requireClient(ops, makeGrant(SCOPED_TYPES, "mcp"));
    const tools = (await listTools(mcpOps)).tools.map((tool) => tool.name);
    assert.deepEqual(
      tools,
      SEVEN_COMMANDS.map((name) => `madarch_${name}`),
    );
    const help = await runCli(["--help"], { operations: cli });
    assert.equal(help.exitCode, 0);
    assert.equal(typeof help.output, "string");
    for (const name of SEVEN_COMMANDS) assert.match(help.output as string, new RegExp(`\\b${name}\\b`));
  });
});

void test("eval: clean agent finds type and creates grounded FR in <= 3 calls (CLI & MCP)", async () => {
  await withEvalOps(async (ops, host, audit) => {
    await runCliFrFlow(ops);
    // Scoped grant types are normalized to entityKind (e.g. "doc.requirement"), while stored nodes
    // use short entityType ("requirement"), so read-back uses a wildcard grant until that is aligned.
    await verifyCreatedFrReads(requireClient(ops, makeGrant(["*"], "cli")));
    await runMcpFrFlow(ops, host);
    assert.ok(audit.some((receipt) => receipt.operation === "graph.write" && receipt.audit?.via === "cli"));
    assert.ok(audit.some((receipt) => receipt.operation === "graph.write" && receipt.audit?.via === "mcp"));
  });
});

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

async function seedContractGraph(kernel: ReturnType<typeof createKernel>) {
  await kernel.use(graphStorage, async (storage) => {
    const scope = { graphId: "ws-eval", subject: "agent", revision: "1" };
    const outcome = await storage.transaction(scope, new AbortController().signal, (tx) =>
      tx.upsert(contractTestGraph()),
    );
    assert.equal(outcome.outcome, "committed");
  });
}

void test("eval: impact of a contract returns an explaining path to the verifying test", async () => {
  const { kernel } = makeEvalStack(makeHost());
  await kernel.start();
  try {
    await seedContractGraph(kernel);
    await kernel.use(operations, async (ops) => {
      const cli = requireClient(ops, makeGrant(["*"], "cli"));
      const mcpOps = requireClient(ops, makeGrant(["*"], "mcp"));
      const cliRes = await runCli(["impact", "contract.write", "--to", "test.write-eval", "--json"], {
        operations: cli,
      });
      assert.equal(cliRes.exitCode, 0);
      const cliImpact = cliRes.output as ImpactResult;
      const mcpImpact = (await invokeTool(
        mcpOps,
        "madarch_impact",
        { id: "contract.write", to: "test.write-eval" },
        new AbortController().signal,
      )) as ImpactResult;
      assert.deepEqual(cliImpact, mcpImpact);
      const firstHit = cliImpact.items[0];
      assert.ok(firstHit, "Expected impact path to verifying test");
      assert.equal(firstHit.id, "test.write-eval");
      assert.equal(firstHit.depth, 2);
      assert.deepEqual(firstHit.path, [
        { from: "contract.write", relation: "implemented-by", to: "svc.graph-ops", reversed: false },
        { from: "svc.graph-ops", relation: "verified-by", to: "test.write-eval", reversed: false },
      ]);
      const shallow = await runCli(["impact", "contract.write", "--to", "test.write-eval", "--depth", "1", "--json"], {
        operations: cli,
      });
      assert.equal(shallow.exitCode, 0);
      assert.deepEqual((shallow.output as ImpactResult).items, []);
    });
  } finally {
    await kernel.stop();
  }
});

void test("eval: copy/paste examples from types execute cleanly and match across CLI and MCP", async () => {
  await withEvalOps(async (ops) => {
    const signal = new AbortController().signal;
    const cli = requireClient(ops, makeGrant(SCOPED_TYPES, "cli"));
    const mcpOps = requireClient(ops, makeGrant(SCOPED_TYPES, "mcp"));
    const catalog = (await runCli(["types", "--json"], { operations: cli })).output as { types: TypeEntry[] };
    assert.deepEqual(
      catalog.types.map((entry) => entry.type),
      ["quote", "requirement", "statement"],
    );
    for (const { type } of catalog.types) {
      const described = (await runCli(["types", type, "--json"], { operations: cli })).output as TypeDetail;
      const cliReplay = await runCli(parseCliExample(described.examples.cli), { operations: cli });
      assert.equal(cliReplay.exitCode, 0);
      const mcpReplay = await invokeTool(mcpOps, described.examples.mcp.name, described.examples.mcp.arguments, signal);
      assert.deepEqual(cliReplay.output, described);
      assert.deepEqual(mcpReplay, described);
    }
  });
});

void test("eval: stale token grant returns check_grant diagnostic without leaking type metadata", async () => {
  await withEvalOps(async (ops) => {
    const signal = new AbortController().signal;
    const staleCli = requireClient(ops, makeGrant(["doc.requirement"], "cli"));
    const staleMcp = requireClient(ops, makeGrant(["doc.requirement"], "mcp"));
    const freshWildcard = requireClient(ops, makeGrant(["*"], "cli"));
    const expected = {
      status: "unavailable",
      hint: { code: "check_grant", commands: ["madarch connect", "madarch connect-mcp"] },
    };
    const cliRes = await runCli(["types", "quote", "--json"], { operations: staleCli });
    assert.equal(cliRes.exitCode, 0);
    assert.deepEqual(cliRes.output, expected);
    for (const key of ["schema", "prerequisites", "relations", "examples"]) {
      assert.equal(Object.hasOwn(cliRes.output as object, key), false);
    }
    assert.deepEqual(await invokeTool(staleMcp, "madarch_types", { type: "quote" }, signal), expected);
    const listRes = await runCli(["types", "--json"], { operations: staleCli });
    assert.deepEqual(
      (listRes.output as { types: TypeEntry[] }).types.map((entry) => entry.type),
      ["requirement"],
    );
    const unknownRes = await runCli(["types", "nonexistent-type", "--json"], { operations: freshWildcard });
    assert.deepEqual(unknownRes.output, { status: "unavailable" });
  });
});
