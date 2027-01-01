import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
import { allowsWorkspaceEntityRelation, compileEntityModel, wireEntityPlugins } from "../apps/madarch/src/entities.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import {
  createProductManagement,
  PRODUCT_MANAGEMENT_PRESET,
  productManagement,
} from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

const NOW = "2026-12-20T00:00:00.000Z";
const COMMIT = "a".repeat(40);

const scopeOf = (ctx: Pick<OperationContext, "workspaceId" | "principal" | "revision" | "audit">) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
  ...(ctx.audit ? { audit: ctx.audit } : {}),
});

const hostOf = (permissions: readonly string[], workspaceId: string) => ({
  current: () => ({
    principal: { id: "grounding-test-agent" },
    actor: { id: "grounding-test-agent", kind: "agent" as const, name: "Grounding Test Agent" },
    workspaceId,
    revision: "1",
    permissions,
    via: "cli" as const,
    opaque: undefined,
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
});

const writeResultSchema = z.object({
  outcome: z.string(),
  written: z.boolean(),
  problems: z.array(z.record(z.string(), z.unknown())).optional(),
});

const sha256Hex = (text: string) => createHash("sha256").update(text).digest("hex");

function buildSourceEvidence(text: string, docPath: string) {
  return { source: "repo", path: docPath, lineStart: 1, lineEnd: 1, commitSha: COMMIT, digest: sha256Hex(text) };
}

async function seedSourceDocument(
  kernel: ReturnType<typeof buildKernel>,
  workspaceId: string,
  id: string,
  text: string,
  docPath: string,
) {
  const citation = buildSourceEvidence(text, docPath);
  const value = {
    id,
    entityType: "file",
    title: docPath,
    path: docPath,
    content: text,
    fillMode: "deterministic",
    evidence: { ...citation, verifiedAt: NOW },
    version: 1,
    createdAt: NOW,
    updatedAt: NOW,
    updatedBy: "grounding-test-agent",
  };
  const scope = { graphId: workspaceId, subject: "grounding-test-agent", revision: "1" };
  const seeded = await kernel.use(graphStorage, (s) =>
    s.transaction(scope, new AbortController().signal, (tx) =>
      tx.upsert([{ id: `node:${id}`, validFrom: NOW, fact: { kind: "node", value } }]),
    ),
  );
  assert.equal(seeded.outcome, "committed", JSON.stringify(seeded));
  return { kind: "citation" as const, id, ...citation };
}

function selectEntityWiring(keep?: ReadonlySet<string>) {
  const wiring = wireEntityPlugins({ resolveScope: scopeOf, pageSize: 200, now: () => NOW });
  if (!keep) return wiring;
  const providers = wiring.providers.filter((p) => keep.has(p.prefix));
  const keptIds = new Set(providers.map((p) => `system.entity.${p.prefix}`));
  const plugins = wiring.plugins.filter((p) => keptIds.has(p.manifest.id));
  const grants = Object.fromEntries(Object.entries(wiring.grants).filter(([id]) => keptIds.has(id)));
  return { providers, plugins, grants, opReads: providers.map((p) => p.token) };
}

function presetExtras(withPreset: boolean) {
  if (!withPreset) return { providers: [], plugins: [], grants: {}, reads: [], perms: [] as string[] };
  return {
    providers: [{ token: productManagement, owner: "product-management", prefix: "template" }],
    plugins: [createProductManagement({ resolveScope: scopeOf })],
    grants: { "product-management": { read: [graph], provide: [productManagement] } },
    reads: [productManagement],
    perms: ["template.read", "template.write"],
  };
}

function workspaceGraph(enabled: ReadonlySet<string>) {
  const model = compileEntityModel();
  return createGraph(
    Object.assign(
      (type: string | undefined, from: string | undefined, to: string | undefined) =>
        model.allowsWorkspaceEntityRelation(type, from, to, (id) => enabled.has(id)),
      { acyclicGroup: model.entityAcyclicGroup },
    ),
    model.entityReferencePolicy,
  );
}

function buildKernel(
  workspaceId: string,
  opts?: { readonly filterPrefixes?: ReadonlySet<string>; readonly withPreset?: true },
) {
  const wiring = selectEntityWiring(opts?.filterPrefixes);
  const preset = presetExtras(Boolean(opts?.withPreset));
  const entityPerms = wiring.providers.flatMap(({ prefix }) => [`${prefix}.read`, `${prefix}.write`]);
  const permissions = [...new Set([...entityPerms, ...preset.perms, "graph.read", "graph.write", "graph.apply"])];
  const gProv = { token: graphOperations, owner: "graph-operations", prefix: "graph" };
  const graphOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, atomicWrites: true });
  return createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage(),
      workspaceGraph(new Set(wiring.providers.map((p) => p.prefix))),
      graphOps,
      ...preset.plugins,
      ...wiring.plugins,
      createOperations({
        host: hostOf(permissions, workspaceId),
        providers: [gProv, ...preset.providers, ...wiring.providers],
        validator: createContractValidator(),
        allowRegistration: true,
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations, operationWriteTransaction] },
      ...preset.grants,
      ...wiring.grants,
      operations: {
        read: [graphOperations, ...preset.reads, ...wiring.opReads],
        provide: [operations, operationRegistry],
      },
    },
  });
}

function relationTypeEnum(api: Operations, type: string): readonly string[] {
  const desc = api.describe(`${type}.relation.link`);
  assert.ok(desc, `missing ${type}.relation.link`);
  const schema = desc.inputSchema as { properties?: { relationType?: { enum?: unknown } } };
  const values = schema.properties?.relationType?.enum;
  assert.ok(Array.isArray(values), `${type}.relation.link relationType must declare enum`);
  return values.filter((v): v is string => typeof v === "string");
}

interface SchemaView {
  grounding?: unknown;
  relations?: {
    out?: readonly string[];
    endpoints?: Readonly<Record<string, readonly [readonly string[], readonly string[]]>>;
  };
}

function assertGroundedType(
  api: Operations,
  validator: ReturnType<typeof createContractValidator>,
  type: string,
  described: SchemaView,
): void {
  assert.notEqual(type, "statement", "statement itself must not declare grounding");
  assert.ok(relationTypeEnum(api, type).includes("has-statement"), `${type}.relation.link enum missing has-statement`);
  const desc = api.describe(`${type}.relation.link`);
  assert.ok(desc?.inputSchema, `missing inputSchema for ${type}.relation.link`);
  const check = validator.compile(desc.inputSchema);
  assert.doesNotThrow(() => {
    check({
      requestId: `req-${type}`,
      relationType: "has-statement",
      fromId: `${type}-1`,
      toId: "statement-1",
      evidence: "statement-1",
    });
  }, `${type}.relation.link rejected has-statement`);
  assert.ok(described.relations?.out?.includes("has-statement"), `${type}.schema relations.out missing has-statement`);
  const endpoint = described.relations?.endpoints?.["has-statement"];
  if (endpoint) assert.deepEqual(endpoint, [[type], ["statement"]], `${type} has-statement endpoint mismatch`);
}

async function verifyAllGroundedSchemas(kernel: ReturnType<typeof buildKernel>, api: Operations): Promise<void> {
  const validator = createContractValidator();
  const listed = (await api.invoke("graph.types", {})) as { types: { type: string }[] };
  assert.ok(listed.types.length > 0, "expected registered entity types");
  const groundedTypes: string[] = [];
  for (const { type } of listed.types) {
    const described = (await api.invoke(`${type}.schema`, {})) as SchemaView;
    if (!described.grounding) continue;
    groundedTypes.push(type);
    assertGroundedType(api, validator, type, described);
  }
  const expectedGrounded = compileEntityModel()
    .definitions.filter((def) => Boolean(def.grounding))
    .map((def) => def.prefix)
    .sort();
  assert.deepEqual([...groundedTypes].sort(), expectedGrounded);
  assert.ok(groundedTypes.includes("software-system"), "software-system must be covered");
  assert.ok(groundedTypes.includes("product"), "product must be covered");
  const stmtSchema = (await api.invoke("statement.schema", {})) as SchemaView;
  assert.ok(!stmtSchema.relations?.out?.includes("has-statement"), "statement must not declare outgoing has-statement");
  assert.ok(relationTypeEnum(api, "statement").includes("has-statement"), "statement keeps incoming has-statement");
  const productSource = await seedSourceDocument(
    kernel,
    "grounding-all-schemas-ws",
    "doc-product-1",
    "Workspace for product and architecture graphs.",
    "docs/product.md",
  );
  const input = { name: "Madarch Studio", summary: "Workspace for product and architecture graphs." };
  const productReceipt = writeResultSchema.parse(
    await api.invoke("graph.write", {
      key: "test-product-grounded",
      create: { type: "product", input, grounding: productSource },
    }),
  );
  assert.equal(productReceipt.outcome, "committed", JSON.stringify(productReceipt));
  assert.equal(productReceipt.written, true);
}

async function verifyPresetSoftwareSystem(kernel: ReturnType<typeof buildKernel>, api: Operations): Promise<void> {
  const description = "Processes invoices, payments, and subscriptions.";
  const source = await seedSourceDocument(
    kernel,
    "pm-clean-grounding-ws",
    "doc-billing-1",
    description,
    "docs/billing.md",
  );
  const receipt = writeResultSchema.parse(
    await api.invoke("graph.write", {
      key: "pm-software-system-grounded",
      create: { type: "software-system", input: { name: "Billing Core", description }, grounding: source },
    }),
  );
  assert.equal(receipt.outcome, "committed", JSON.stringify(receipt));
  assert.equal(receipt.written, true);
  const list = (await api.invoke("software-system.list", {})) as { items: { id: string; name: string }[] };
  const created = list.items[0];
  assert.ok(created, "expected created software-system");
  assert.equal(list.items.length, 1);
  assert.equal(created.name, "Billing Core");
  const detail = (await api.invoke("software-system.get", { id: created.id })) as {
    outgoing: { relationType: string; fromId: string; toId: string; active: boolean }[];
  };
  const edge = detail.outgoing.find((e) => e.relationType === "has-statement" && e.active);
  assert.ok(edge, "expected active outgoing has-statement edge");
  assert.equal(edge.fromId, created.id);
  assert.ok(edge.toId.length > 0);
}

void test(
  "all registered schemas with grounding allow has-statement in relation.link and schema",
  { timeout: 15_000 },
  async () => {
    const kernel = buildKernel("grounding-all-schemas-ws");
    await kernel.start();
    try {
      await kernel.use(operations, (api) => verifyAllGroundedSchemas(kernel, api));
    } finally {
      await kernel.stop();
    }
  },
);

void test(
  "clean product-management preset commits software-system via create.grounding",
  { timeout: 15_000 },
  async () => {
    const pmEntities = new Set(PRODUCT_MANAGEMENT_PRESET.pluginIds);
    assert.ok(
      pmEntities.has("software-system") && pmEntities.has("statement") && pmEntities.has("quote"),
      "product-management preset pluginIds must include software-system, statement, and quote",
    );
    const kernel = buildKernel("pm-clean-grounding-ws", { filterPrefixes: pmEntities, withPreset: true });
    await kernel.start();
    try {
      await kernel.use(operations, (api) => verifyPresetSoftwareSystem(kernel, api));
    } finally {
      await kernel.stop();
    }
  },
);

async function seedNode(
  kernel: ReturnType<typeof buildKernel>,
  workspaceId: string,
  value: Record<string, unknown>,
): Promise<void> {
  const id = String(value.id);
  const scope = { graphId: workspaceId, subject: "grounding-test-agent", revision: "1" };
  const res = await kernel.use(graphStorage, (st) =>
    st.transaction(scope, new AbortController().signal, (tx) =>
      tx.upsert([{ id: `node:${id}`, validFrom: NOW, fact: { kind: "node", value } }]),
    ),
  );
  assert.equal(res.outcome, "committed", JSON.stringify(res));
}

const LEGACY_ROWS = [
  { id: "task-hs-1", entityType: "task", title: "Task HS", summary: "S", status: "todo", priority: "medium", tags: [] },
  {
    id: "adr-hs-1",
    entityType: "adr",
    title: "ADR HS",
    context: "C",
    decision: "D",
    consequences: "Q",
    date: "2026-12-20",
    status: "proposed",
    tags: [],
  },
  {
    id: "stmt-hs-1",
    entityType: "statement",
    name: "stmt-hs-1",
    title: "Stmt",
    text: "S",
    page: "task",
    order: 0,
    language: "en",
    author: "t",
    authorKind: "agent",
    availability: "available",
    support: "unverified",
    acceptance: "proposed",
    freshness: "fresh",
  },
] as const;

async function seedEdge(kernel: ReturnType<typeof buildKernel>, ws: string, value: Record<string, unknown>) {
  const id = String(value.id);
  const scope = { graphId: ws, subject: "grounding-test-agent", revision: "1" };
  const res = await kernel.use(graphStorage, (st) =>
    st.transaction(scope, new AbortController().signal, (tx) =>
      tx.upsert([{ id: `edge:${id}`, validFrom: NOW, fact: { kind: "edge", value } }]),
    ),
  );
  assert.equal(res.outcome, "committed", JSON.stringify(res));
}

async function seedLegacyEntities(kernel: ReturnType<typeof buildKernel>, ws: string, citation: object) {
  const ev = { ...citation, verifiedAt: NOW };
  const base = { fillMode: "deterministic", evidence: ev, version: 1, createdAt: NOW, updatedAt: NOW, updatedBy: "t" };
  for (const row of LEGACY_ROWS) await seedNode(kernel, ws, { ...base, ...row });
  await seedEdge(kernel, ws, {
    ...base,
    id: "grounded-in:stmt-hs-1:doc-legacy-1",
    relationType: "grounded-in",
    fromId: "stmt-hs-1",
    toId: "doc-legacy-1",
    active: true,
  });
}

async function verifyLegacyHasStatementWrites(kernel: ReturnType<typeof buildKernel>, api: Operations): Promise<void> {
  const ws = "pm-legacy-has-statement-ws";
  const pmIds = new Set(PRODUCT_MANAGEMENT_PRESET.pluginIds);
  const pmEnabled = (id: string) => pmIds.has(id);
  assert.equal(allowsWorkspaceEntityRelation("has-statement", "task", "statement", pmEnabled), true);
  assert.equal(allowsWorkspaceEntityRelation("has-statement", "adr", "statement", pmEnabled), true);
  const src = await seedSourceDocument(kernel, ws, "doc-legacy-1", "Legacy rule grounding.", "docs/legacy.md");
  await seedLegacyEntities(kernel, ws, src);
  for (const type of ["task", "adr"] as const) {
    const schema = (await api.invoke(`${type}.schema`, {})) as {
      relations?: { out?: readonly string[] };
    };
    assert.ok(schema.relations?.out?.includes("has-statement"), `${type}.schema relations.out missing has-statement`);
    const res = (await api.invoke(`${type}.relation.link`, {
      requestId: `link-${type}-hs`,
      relationType: "has-statement",
      fromId: `${type}-hs-1`,
      toId: "stmt-hs-1",
      evidence: "stmt-hs-1",
    })) as { outcome?: string };
    assert.equal(res.outcome, "committed", `${type}.relation.link failed: ${JSON.stringify(res)}`);
  }
}

void test(
  "task and adr allow and commit has-statement links through graph relation index",
  { timeout: 15_000 },
  async () => {
    const pmEntities = new Set(PRODUCT_MANAGEMENT_PRESET.pluginIds);
    const kernel = buildKernel("pm-legacy-has-statement-ws", { filterPrefixes: pmEntities, withPreset: true });
    await kernel.start();
    try {
      await kernel.use(operations, (api) => verifyLegacyHasStatementWrites(kernel, api));
    } finally {
      await kernel.stop();
    }
  },
);
