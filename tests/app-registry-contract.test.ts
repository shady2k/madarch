import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { graph, GRAPH_EVENTS, graphStorage } from "../packages/contracts/graph/src/index.ts";
import {
  operationRegistry,
  operations,
  operationWriteTransaction,
  type OperationContext,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { allowsEntityRelation, entityReferencePolicy, wireEntityPlugins } from "../apps/madarch/src/entities.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

type HostMode = "cli" | "system";

const scopeOf = (ctx: Pick<OperationContext, "workspaceId" | "principal" | "revision" | "audit">) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
  ...(ctx.audit ? { audit: ctx.audit } : {}),
});

const hostOf = (permissions: readonly string[], mode: () => HostMode) => ({
  current: () => {
    const via = mode();
    return {
      principal: { id: via === "cli" ? "contract-test-agent" : "contract-test-system" },
      ...(via === "cli"
        ? { actor: { id: "contract-test-agent", kind: "agent" as const, name: "Contract Test Agent" } }
        : {}),
      workspaceId: "contract-test-ws",
      revision: "1",
      permissions,
      via,
      opaque: undefined,
      signal: new AbortController().signal,
    };
  },
  subscribe: () => () => {},
});

const typesListSchema = z.object({ types: z.array(z.object({ type: z.string(), title: z.string().optional() })) });
const typeDetailSchema = z.object({ type: z.string(), writeExample: z.record(z.string(), z.unknown()).optional() });
const writeResultSchema = z.object({
  outcome: z.string(),
  written: z.boolean(),
  replayed: z.boolean().optional(),
  results: z.array(z.unknown()).optional(),
  problems: z.array(z.unknown()).optional(),
});
const eventsListSchema = z.object({ items: z.array(z.record(z.string(), z.unknown())) });

const allPermissions = (providers: readonly { readonly prefix: string }[]) => [
  ...new Set([
    ...providers.flatMap(({ prefix }) => [`${prefix}.read`, `${prefix}.write`]),
    "graph.read",
    "graph.write",
    "graph.apply",
    "events.audit.read",
  ]),
];

function buildKernel(getMode: () => HostMode) {
  const wiring = wireEntityPlugins({ resolveScope: scopeOf, pageSize: 200, now: () => "2026-12-20T00:00:00.000Z" });
  const perms = allPermissions(wiring.providers);
  const graphOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, atomicWrites: true });
  const eventsOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, mode: "events" });
  return createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage(),
      createGraph(allowsEntityRelation, entityReferencePolicy),
      graphOps,
      eventsOps,
      ...wiring.plugins,
      createOperations({
        host: hostOf(perms, getMode),
        providers: [{ token: graphOperations, owner: "graph-operations", prefix: "graph" }, ...wiring.providers],
        validator: createContractValidator(),
        allowRegistration: true,
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations, operationWriteTransaction] },
      "events-operations": { read: [graph, operationRegistry], provide: [] },
      ...wiring.grants,
      operations: { read: [graphOperations, ...wiring.opReads], provide: [operations, operationRegistry] },
    },
  });
}

async function runWriteExamples(api: Operations): Promise<void> {
  const listed = typesListSchema.parse(await api.invoke("graph.types", {}));
  assert.ok(listed.types.length > 0, "expected enabled entity types");
  let executed = 0;
  for (const entry of listed.types) {
    const detail = typeDetailSchema.parse(await api.invoke("graph.types", { type: entry.type }));
    if (!detail.writeExample) continue;
    const receipt = writeResultSchema.parse(await api.invoke("graph.write", detail.writeExample));
    assert.equal(receipt.outcome, "committed", `writeExample failed for ${entry.type}: ${JSON.stringify(receipt)}`);
    assert.equal(receipt.written, true, `writeExample did not write for ${entry.type}`);
    assert.notEqual(receipt.replayed, true, `writeExample replayed unexpectedly for ${entry.type}`);
    executed += 1;
  }
  assert.ok(executed >= 1, "at least one official writeExample must be exercised");
}

async function runNegativePolicyChecks(api: Operations): Promise<void> {
  await assert.rejects(
    () =>
      api.invoke("requirement.create", {
        requestId: "neg-slug",
        title: "REQ-001",
        statement: "After saving a change, keep its receipt.",
        status: "draft",
      }),
    /technical slug or ID|Invalid/,
  );
  const ungrounded = (await api.invoke("requirement.create", {
    requestId: "neg-ungrounded",
    statement: "After saving a change, keep its receipt.",
    status: "draft",
  })) as { outcome?: string; gaps?: { code?: string }[] };
  assert.equal(ungrounded.outcome, "rolled_back");
  assert.ok(ungrounded.gaps?.some((gap) => gap.code === "unverified_evidence"));
  await assert.rejects(
    () =>
      api.invoke("statement.relation.link", {
        requestId: "neg-evidence",
        fromId: "statement-1",
        toId: "quote-1",
        relationType: "grounded-in",
      }),
    /Evidence required|Evidence source unavailable|Invalid/,
  );
}

async function runEnsureDefaultsCheck(api: Operations, setMode: (next: HostMode) => void): Promise<void> {
  setMode("system");
  assert.ok(api.describe("data-query.ensure-defaults"), "data-query.ensure-defaults must be registered");
  const before = eventsListSchema.parse(await api.invoke("events.list", { limit: 200 }));
  assert.equal(before.items.length, 0, "fresh graph changes feed must start empty");
  const first = (await api.invoke("data-query.ensure-defaults", {})) as { queries: readonly { created: boolean }[] };
  assert.ok(first.queries.length > 0, "expected default queries to be initialized");
  const afterFirst = eventsListSchema.parse(await api.invoke("events.list", { limit: 200 }));
  const systemReceipts = afterFirst.items.filter(
    (item) =>
      item["topic"] === "operation.receipt" && (item["audit"] as { via?: string } | undefined)?.via === "system",
  );
  assert.equal(systemReceipts.length, 0, "system operation receipts must stay out of changes feed");
  const second = (await api.invoke("data-query.ensure-defaults", {})) as { queries: readonly { created: boolean }[] };
  assert.ok(
    second.queries.every((q) => !q.created),
    "second ensure-defaults must be idempotent",
  );
  const afterSecond = eventsListSchema.parse(await api.invoke("events.list", { limit: 200 }));
  assert.equal(afterSecond.items.length, afterFirst.items.length, "second ensure-defaults must emit no new events");
}

void test(
  "full apps/madarch registry contract executes types writeExamples and enforces policies",
  { timeout: 15_000 },
  async () => {
    const mode: HostMode = "cli";
    const kernel = buildKernel(() => mode);
    await kernel.start();
    try {
      await kernel.use(operations, async (api) => {
        await runWriteExamples(api);
        await runNegativePolicyChecks(api);
      });
    } finally {
      await kernel.stop();
    }
  },
);

void test(
  "fresh graph ensure-defaults keeps system receipts out of changes and is idempotent",
  { timeout: 15_000 },
  async () => {
    let mode: HostMode = "system";
    const kernel = buildKernel(() => mode);
    await kernel.start();
    try {
      await kernel.use(operations, (api) =>
        runEnsureDefaultsCheck(api, (next) => {
          mode = next;
        }),
      );
    } finally {
      await kernel.stop();
    }
  },
);
