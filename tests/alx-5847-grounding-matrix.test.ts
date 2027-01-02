import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { graph, GRAPH_EVENTS, graphStorage } from "../packages/contracts/graph/src/index.ts";
import { results } from "../packages/contracts/graph/src/operation-results.ts";
import type { GroundedWriteInput } from "../packages/contracts/graph/src/operations.ts";
import {
  operationRegistry,
  operations,
  operationWriteTransaction,
  type OperationContext,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { compileEntityModel, wireEntityPlugins } from "../apps/madarch/src/entities.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";

type Grounding = GroundedWriteInput["create"]["grounding"];
type GroundingKind = Exclude<Grounding["kind"], "structural">;
const NOW = "2026-12-20T00:00:00.000Z";
const COMMIT = "b".repeat(40);
const WORKSPACE_ID = "alx-5847-grounding-matrix-ws";
const sha256Hex = (text: string) => createHash("sha256").update(text).digest("hex");
const scopeOf = (ctx: Pick<OperationContext, "workspaceId" | "principal" | "revision" | "audit">) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
  ...(ctx.audit ? { audit: ctx.audit } : {}),
});
const hostOf = (permissions: readonly string[], workspaceId: string) => ({
  current: () => ({
    principal: { id: "matrix-agent" },
    actor: { id: "matrix-agent", kind: "agent" as const, name: "Matrix Test Agent" },
    workspaceId,
    revision: "1",
    permissions,
    via: "cli" as const,
    opaque: undefined,
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
});
const problemSchema = z.object({ code: z.string(), path: z.string().optional() });
const writeResultSchema = z.object({
  outcome: z.string(),
  written: z.boolean(),
  reason: z.string().optional(),
  problems: z.array(problemSchema).optional(),
});
const listItemsSchema = z.object({
  items: z.array(z.object({ name: z.string().optional(), identifier: z.string().optional() })),
});
const graphPlugin = (enabled: ReadonlySet<string>) => {
  const model = compileEntityModel();
  const allows = (type: string | undefined, from: string | undefined, to: string | undefined) =>
    model.allowsWorkspaceEntityRelation(type, from, to, (id) => enabled.has(id));
  return createGraph(Object.assign(allows, { acyclicGroup: model.entityAcyclicGroup }), model.entityReferencePolicy);
};

function buildKernel(workspaceId: string) {
  const wiring = wireEntityPlugins({ resolveScope: scopeOf, pageSize: 200, now: () => NOW });
  const entityPerms = wiring.providers.flatMap(({ prefix }) => [`${prefix}.read`, `${prefix}.write`]);
  const permissions = [...new Set([...entityPerms, "graph.read", "graph.write", "graph.apply"])];
  const gProv = { token: graphOperations, owner: "graph-operations", prefix: "graph" };
  const graphOps = createGraphOperations({ resolveScope: scopeOf, onAccessChange: () => () => {}, atomicWrites: true });
  return createKernel({
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    plugins: [
      createMemoryGraphStorage(),
      graphPlugin(new Set(wiring.providers.map((p) => p.prefix))),
      graphOps,
      ...wiring.plugins,
      createOperations({
        host: hostOf(permissions, workspaceId),
        providers: [gProv, ...wiring.providers],
        validator: createContractValidator(),
        allowRegistration: true,
      }),
    ],
    grants: {
      "graph-storage-memory": { read: [], provide: [graphStorage] },
      "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
      "graph-operations": { read: [graph], provide: [graphOperations, operationWriteTransaction] },
      ...wiring.grants,
      operations: { read: [graphOperations, ...wiring.opReads], provide: [operations, operationRegistry] },
    },
  });
}

async function seedSourceFile(kernel: ReturnType<typeof buildKernel>, id: string, text: string, docPath: string) {
  const citation = {
    source: "repo",
    path: docPath,
    lineStart: 1,
    lineEnd: 1,
    commitSha: COMMIT,
    digest: sha256Hex(text),
  };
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
    updatedBy: "matrix-agent",
  };
  const scope = { graphId: WORKSPACE_ID, subject: "matrix-agent", revision: "1" };
  const res = await kernel.use(graphStorage, (s) =>
    s.transaction(scope, new AbortController().signal, (tx) =>
      tx.upsert([{ id: `node:${id}`, validFrom: NOW, fact: { kind: "node", value } }]),
    ),
  );
  assert.equal(res.outcome, "committed", JSON.stringify(res));
  return { kind: "citation" as const, id, ...citation };
}

async function createQuoteRef(api: Operations, requestId: string, text: string) {
  const created = await api.invoke("quote.create", {
    requestId,
    text,
    author: "Product Owner",
    context: "Sprint planning",
  });
  assert.equal(z.object({ outcome: z.string() }).parse(created).outcome, "committed", JSON.stringify(created));
  const listSchema = z.object({ items: z.array(z.object({ id: z.string(), text: z.string() })) });
  const quote = listSchema.parse(await api.invoke("quote.list", {})).items.find((q) => q.text === text);
  assert.ok(quote, "expected created quote in quote.list");
  return { kind: "quote-ref" as const, id: quote.id };
}

type Binding = Readonly<{ target: string; field: string }>;
const stmtWrite = (
  label: string,
  name: string,
  page: string,
  text: string,
  authorKind: "agent" | "person",
  binding: Binding,
) => ({
  type: "statement",
  action: "create",
  label,
  binding: { target: binding.target, field: binding.field, id: binding.field },
  input: {
    name,
    page,
    order: 0,
    text,
    language: "en",
    author: authorKind === "person" ? "human" : "matrix-agent",
    authorKind,
    availability: "available",
    support: "unverified",
    acceptance: "proposed",
    freshness: "fresh",
  },
});

const linkHs = (type: string, from: string, stmt: string, ev = stmt) => ({
  type,
  action: "relation.link",
  input: {
    relationType: "has-statement",
    fromId: `@local:${from}:${type}`,
    toId: `@local:${stmt}:statement`,
    evidence: `@local:${ev}:statement`,
  },
});
const reqWrite = (label: string, id: string, text: string, stmt: string) => ({
  type: "requirement",
  action: "create",
  label,
  input: {
    identifier: id,
    title: `Requirement ${id}`,
    statement: text,
    status: "draft",
    evidence: `@local:${stmt}:statement`,
  },
});
const refinesWrite = (from: string, to: string, ev: string) => ({
  type: "requirement",
  action: "relation.link",
  input: {
    relationType: "refines",
    fromId: `@local:${from}:requirement`,
    toId: `@local:${to}:requirement`,
    evidence: `@local:${ev}:statement`,
  },
});
const sysWrite = (label: string, name: string, description: string, ev: string) => ({
  type: "software-system",
  action: "create",
  label,
  input: { name, description, evidence: `@local:${ev}:statement` },
});
const groundWrite = (label: string, quoteId: string) => ({
  type: "statement",
  action: "relation.link",
  input: { relationType: "grounded-in", fromId: `@local:${label}:statement`, toId: quoteId, evidence: "quote" },
});

const assertRolledBackWith = async (
  api: Operations,
  key: string,
  payload: Record<string, unknown>,
  expected: Readonly<{ code: string; path: string }>,
) => {
  const raw = await api.invoke("graph.write", { key, ...payload });
  const res = writeResultSchema.parse(raw);
  assert.equal(res.outcome, "rolled_back", `${key}: ${JSON.stringify(raw)}`);
  assert.equal(res.written, false, `${key} must not write`);
  const matched = res.problems?.some((p) => p.code === expected.code && p.path === expected.path);
  assert.ok(matched, `${key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(raw)}`);
};

const assertAbsent = async (api: Operations, op: string, field: "name" | "identifier", values: readonly string[]) => {
  const items = listItemsSchema.parse(await api.invoke(op, {})).items;
  for (const value of values) {
    assert.ok(!items.some((item) => item[field] === value), `${op} must not persist rolled-back ${field}=${value}`);
  }
};

function readLinks(kernel: ReturnType<typeof buildKernel>, id: string) {
  const scope = { graphId: WORKSPACE_ID, subject: "matrix-agent", revision: "1" };
  return kernel.use(graph, (backend) =>
    backend.read(scope, { edgeEndpointId: id, limit: 50 }, new AbortController().signal),
  );
}

async function assertLinks(kernel: ReturnType<typeof buildKernel>, id: string, expected: Record<string, string>) {
  const row = z.object({
    kind: z.literal("edge"),
    value: z.object({ relationType: z.string(), toId: z.string(), fromId: z.string(), active: z.boolean() }),
  });
  const batch = await readLinks(kernel, id);
  const actual = Object.fromEntries(
    batch.items.flatMap((item) => {
      const parsed = row.safeParse(item);
      if (!parsed.success) return [];
      const edge = parsed.data.value;
      return edge.active && edge.fromId === id ? [[edge.relationType, edge.toId]] : [];
    }),
  );
  for (const [type, target] of Object.entries(expected)) assert.equal(actual[type], target, JSON.stringify(actual));
}

async function commitGrounded(api: Operations, key: string, create: GroundedWriteInput["create"]) {
  const receipt = results.write.parse(await api.invoke("graph.write", { key, create }));
  assert.equal(receipt.outcome, "committed", JSON.stringify(receipt));
  const entity = receipt.results?.find(({ ref }) => ref === "entity");
  assert.ok(entity, JSON.stringify(receipt));
  return entity;
}

type SubjectCase = Readonly<{ label: string; type: string; input: (s: string, t: string) => Record<string, string> }>;
const SUBJECT_CASES: readonly SubjectCase[] = [
  { label: "software-system", type: "software-system", input: (s, t) => ({ name: `Billing ${s}`, description: t }) },
  {
    label: "requirement-draft",
    type: "requirement",
    input: (s, t) => ({ identifier: `FR-D-${s}`, title: `Draft ${s}`, statement: t, status: "draft" }),
  },
  {
    label: "requirement-no-status",
    type: "requirement",
    input: (s, t) => ({ identifier: `FR-N-${s}`, title: `NoStatus ${s}`, statement: t }),
  },
  { label: "product", type: "product", input: (s, t) => ({ name: `Product ${s}`, summary: t }) },
];

async function runSuccessMatrix(kernel: ReturnType<typeof buildKernel>, api: Operations) {
  const text = "The system records every immutable invoice event.";
  const citation = await seedSourceFile(kernel, "doc-matrix-1", text, "docs/matrix.md");
  const quoteRef = await createQuoteRef(api, "seed-q-1", text);
  const groundings: Record<GroundingKind, Grounding> = {
    quote: { kind: "quote", text, author: "Product Owner", context: "Interview" },
    "quote-ref": quoteRef,
    citation,
  };
  for (const subject of SUBJECT_CASES) {
    for (const kind of Object.keys(groundings) as GroundingKind[]) {
      const s = `${subject.label}-${kind}`;
      const grounding: Grounding =
        kind === "quote"
          ? { kind: "quote", text: `${text} [${s}]`, author: "Product Owner", context: `Interview ${s}` }
          : groundings[kind];
      const payload = { create: { type: subject.type, input: subject.input(s, text), grounding } };
      const receipt = writeResultSchema.parse(await api.invoke("graph.write", { key: `matrix-ok-${s}`, ...payload }));
      assert.equal(receipt.outcome, "committed", `${s}: ${JSON.stringify(receipt)}`);
      assert.equal(receipt.written, true, `${s} must be written`);
    }
  }
}

async function assertBadGroundings(api: Operations, citation: Extract<Grounding, { kind: "citation" }>, text: string) {
  const bad: Record<
    Exclude<GroundingKind, "quote">,
    { grounding: Grounding; expected: { code: string; path: string } }
  > = {
    "quote-ref": {
      grounding: { kind: "quote-ref", id: "quote-does-not-exist" },
      expected: { code: "statement_evidence_source_unavailable", path: "/writes/1/input" },
    },
    citation: {
      grounding: { ...citation, digest: "0".repeat(64) },
      expected: { code: "unverified_evidence", path: "/writes/1/input" },
    },
  };
  for (const kind of Object.keys(bad) as (keyof typeof bad)[]) {
    const input = { name: `Bad ${kind}`, description: text };
    const create = { type: "software-system", input, grounding: bad[kind].grounding };
    await assertRolledBackWith(api, `matrix-bad-${kind}`, { create }, bad[kind].expected);
  }
  await assertAbsent(api, "software-system.list", "name", ["Bad quote-ref", "Bad citation"]);
}

async function assertHumanQuoteRejected(api: Operations, quoteId: string, text: string) {
  const writes = [
    stmtWrite("stmt", "Human quote statement", "software-system", text, "person", {
      target: "sys",
      field: "description",
    }),
    groundWrite("stmt", quoteId),
    {
      type: "software-system",
      action: "create",
      label: "sys",
      input: { name: "Human Quote System", description: text, evidence: "@local:stmt:statement" },
    },
    {
      type: "software-system",
      action: "relation.link",
      input: {
        relationType: "has-statement",
        fromId: "@local:sys:software-system",
        toId: "@local:stmt:statement",
        evidence: "@local:stmt:statement",
      },
    },
  ];
  await assertRolledBackWith(
    api,
    "matrix-bad-human-quote",
    { writes },
    { code: "unverified_evidence", path: "/writes/1/input" },
  );
  await assertAbsent(api, "software-system.list", "name", ["Human Quote System"]);
  await assertAbsent(api, "statement.list", "name", ["Human quote statement"]);
}

async function assertDomainEdgeQuoteRejected(api: Operations, quoteId: string, text: string) {
  const writes = [
    stmtWrite("s1", "Domain edge quote one", "requirement", text, "agent", { target: "req1", field: "statement" }),
    stmtWrite("s2", "Domain edge quote two", "requirement", text, "agent", { target: "req2", field: "statement" }),
    groundWrite("s1", quoteId),
    groundWrite("s2", quoteId),
    reqWrite("req1", "FR-E-1", text, "s1"),
    reqWrite("req2", "FR-E-2", text, "s2"),
    linkHs("requirement", "req1", "s1"),
    linkHs("requirement", "req2", "s2"),
    refinesWrite("req1", "req2", "s1"),
  ];
  await assertRolledBackWith(
    api,
    "matrix-bad-domain-edge-quote",
    { writes },
    {
      code: "unverified_evidence",
      path: "/writes/8/input",
    },
  );
  await assertAbsent(api, "requirement.list", "identifier", ["FR-E-1", "FR-E-2"]);
  await assertAbsent(api, "statement.list", "name", ["Domain edge quote one", "Domain edge quote two"]);
}

async function assertForgedHasStatementRejected(api: Operations, quoteId: string, text: string) {
  const binding = { target: "sys", field: "description" };
  const writes = [
    stmtWrite("s1", "Forged statement one", "software-system", text, "agent", binding),
    stmtWrite("s2", "Forged statement two", "software-system", text, "agent", binding),
    groundWrite("s1", quoteId),
    groundWrite("s2", quoteId),
    sysWrite("sys", "Forged HS System", text, "s1"),
    linkHs("software-system", "sys", "s1"),
    linkHs("software-system", "sys", "s2", "s1"),
  ];
  await assertRolledBackWith(
    api,
    "matrix-bad-forged-has-statement",
    { writes },
    {
      code: "unverified_evidence",
      path: "/writes/6/input",
    },
  );
  await assertAbsent(api, "software-system.list", "name", ["Forged HS System"]);
  await assertAbsent(api, "statement.list", "name", ["Forged statement one", "Forged statement two"]);
}

async function runRollbackMatrix(kernel: ReturnType<typeof buildKernel>, api: Operations) {
  const text = "Invalid grounding must roll back atomically.";
  const citation = await seedSourceFile(kernel, "doc-matrix-bad", text, "docs/bad.md");
  const existingQuote = await createQuoteRef(api, "seed-q-bad", text);
  await assertBadGroundings(api, citation, text);
  await assertHumanQuoteRejected(api, existingQuote.id, text);
  await assertDomainEdgeQuoteRejected(api, existingQuote.id, text);
  await assertForgedHasStatementRejected(api, existingQuote.id, text);
}

void test(
  "grounding matrix: quote, quote-ref, and citation commit across entity types and phases",
  { timeout: 20_000 },
  async () => {
    const kernel = buildKernel(WORKSPACE_ID);
    await kernel.start();
    try {
      await kernel.use(operations, async (api) => {
        await runSuccessMatrix(kernel, api);
        await runRollbackMatrix(kernel, api);
      });
    } finally {
      await kernel.stop();
    }
  },
);

const generatedInput = {
  role: {
    name: "Order operator",
    summary: "An order operator reviews pending orders.",
    status: "draft",
    requiredRelations: { partOf: ["system-structural"] },
  },
  "use-case": {
    identifier: "UC-STRUCT",
    name: "Review pending orders",
    goal: "An order operator reviews pending orders.",
    status: "draft",
    ownerId: "system-structural",
    participants: JSON.stringify([{ id: "operator", label: "Order operator", targetRef: "persona-structural" }]),
  },
};

async function seedStructuralNodes(
  kernel: ReturnType<typeof buildKernel>,
  nodes: readonly { id: string; entityType: string; status?: string; validFrom?: string }[],
) {
  const scope = { graphId: WORKSPACE_ID, subject: "matrix-agent", revision: "1" };
  await kernel.use(graphStorage, (storage) =>
    storage.transaction(scope, new AbortController().signal, (tx) =>
      tx.upsert(
        nodes.map(({ validFrom, ...value }) => ({
          id: `node:${value.id}`,
          validFrom: validFrom ?? NOW,
          fact: { kind: "node", value: { ...value, title: value.id, version: 1, createdBy: "local" } },
        })),
      ),
    ),
  );
}

function draftRefusalCases() {
  return [
    {
      type: "role",
      input: { ...generatedInput.role, name: "Active order operator", status: "active" },
      code: "unverified_evidence",
      field: "requiredRelations/partOf",
    },
    {
      type: "use-case",
      input: { ...generatedInput["use-case"], identifier: "UC-ACTIVE", status: "active" },
      code: "unverified_evidence",
      field: "ownerId",
    },
    {
      type: "role",
      input: { ...generatedInput.role, name: "Wrong target", requiredRelations: { partOf: ["persona-structural"] } },
      code: "invalid_required_target",
      field: "requiredRelations/partOf",
    },
    {
      type: "use-case",
      input: { ...generatedInput["use-case"], ownerId: "persona-structural" },
      code: "invalid_owner",
      field: "ownerId",
    },
  ];
}

async function checkDraftRefusals(api: Operations, grounding: Grounding, role: { id: string; version: number }) {
  for (const [index, { type, input, code, field }] of draftRefusalCases().entries()) {
    await assertRolledBackWith(
      api,
      `draft-refusal-${String(index)}`,
      { create: { type, input, grounding } },
      {
        code,
        path: `/writes/2/input/${field}`,
      },
    );
  }
  await assertRolledBackWith(
    api,
    "promote-role",
    {
      writes: [
        {
          type: "role",
          action: "update",
          input: { id: role.id, expectedVersion: role.version, patch: { status: "active" } },
        },
      ],
    },
    { code: "unverified_evidence", path: "/writes/0/input/requiredRelations/partOf" },
  );
}

void test("grounded writer builds role and use-case links", async () => {
  const kernel = buildKernel(WORKSPACE_ID);
  await kernel.start();
  try {
    await seedStructuralNodes(kernel, [
      { id: "system-structural", entityType: "software-system", status: "active" },
      { id: "persona-structural", entityType: "persona", status: "active" },
    ]);
    await kernel.use(operations, async (api) => {
      const grounding = await createQuoteRef(api, "seed-structural-quote", generatedInput.role.summary);
      const role = await commitGrounded(api, "generated-role", { type: "role", input: generatedInput.role, grounding });
      await assertLinks(kernel, role.id, { partOf: "system-structural" });
      const useCase = await commitGrounded(api, "generated-use-case", {
        type: "use-case",
        input: generatedInput["use-case"],
        grounding,
      });
      await assertLinks(kernel, useCase.id, { "doc.use-case-system": "system-structural" });
      await checkDraftRefusals(api, grounding, role);
    });
  } finally {
    await kernel.stop();
  }
});

type StructuralEvidence = Extract<Grounding, { kind: "structural" }>;

async function writeStatesAndTransition(
  kernel: ReturnType<typeof buildKernel>,
  api: Operations,
  grounding: StructuralEvidence,
) {
  const queued = await commitGrounded(api, "queued", {
    type: "state",
    input: { name: "Queued", ownerId: "orders-machine", initial: true },
    grounding,
  });
  const shipped = await commitGrounded(api, "shipped", {
    type: "state",
    input: { name: "Shipped", ownerId: "orders-machine", final: true },
    grounding,
  });
  await assertLinks(kernel, queued.id, { "state-belongs-to-machine": "orders-machine" });
  const input = {
    name: "Ship order",
    ownerId: "orders-machine",
    requiredRelations: { "transition-from": [queued.id], "transition-to": [shipped.id] },
  };
  const transition = await commitGrounded(api, "ship", { type: "transition", input, grounding });
  await assertLinks(kernel, transition.id, {
    "transition-machine": "orders-machine",
    "transition-from": queued.id,
    "transition-to": shipped.id,
  });
  return input;
}

async function checkInvalidStructures(
  api: Operations,
  grounding: StructuralEvidence,
  input: Awaited<ReturnType<typeof writeStatesAndTransition>>,
) {
  for (const ownerId of ["hidden-machine", "orders-requirement"]) {
    await assertRolledBackWith(
      api,
      `bad-owner-${ownerId}`,
      {
        create: { type: "state", input: { name: "Wrong owner", ownerId }, grounding },
      },
      { code: "invalid_owner", path: "/writes/0/input/ownerId" },
    );
  }
  await assertRolledBackWith(
    api,
    "other-owner",
    {
      create: {
        type: "transition",
        input: { ...input, name: "Wrong transition owner", ownerId: "other-machine" },
        grounding,
      },
    },
    { code: "invalid_target_owner", path: "/writes/0/input/requiredRelations/transition-from" },
  );
  await assertRolledBackWith(
    api,
    "bad-structure-source",
    {
      create: {
        type: "state",
        input: { name: "Unverified state", ownerId: "orders-machine" },
        grounding: { ...grounding, digest: "0".repeat(64) },
      },
    },
    { code: "unverified_evidence", path: "/writes/0/input/evidence" },
  );
}

async function checkStructuralRollback(
  kernel: ReturnType<typeof buildKernel>,
  api: Operations,
  evidence: StructuralEvidence,
  input: Awaited<ReturnType<typeof writeStatesAndTransition>>,
) {
  const links = await readLinks(kernel, "orders-machine");
  await assertRolledBackWith(
    api,
    "failed-batch",
    {
      writes: [
        {
          type: "state",
          action: "create",
          label: "state",
          input: { name: "Rolled back state", ownerId: "orders-machine", evidence },
        },
        {
          type: "transition",
          action: "create",
          input: {
            ...input,
            name: "Rolled back transition",
            ownerId: "other-machine",
            evidence,
            requiredRelations: { ...input.requiredRelations, "transition-from": ["@local:state:state"] },
          },
        },
      ],
    },
    { code: "invalid_target_owner", path: "/writes/1/input/requiredRelations/transition-from" },
  );
  assert.deepEqual(await readLinks(kernel, "orders-machine"), links);
  await assertAbsent(api, "state.list", "name", ["Wrong owner", "Unverified state", "Rolled back state"]);
  await assertAbsent(api, "transition.list", "name", ["Wrong transition owner", "Rolled back transition"]);
}

async function writeCriterionAndTestCase(
  kernel: ReturnType<typeof buildKernel>,
  api: Operations,
  citation: Extract<Grounding, { kind: "citation" }>,
) {
  const grounding = { ...citation, kind: "structural" as const };
  const testCase = await commitGrounded(api, "ship-test", {
    type: "test-case",
    input: { name: "Ships a queued order", ownerId: "structural-file" },
    grounding,
  });
  await assertLinks(kernel, testCase.id, { "code.test-case-file": "structural-file" });
  const criterion = await commitGrounded(api, "ship-criterion", {
    type: "acceptance-criterion",
    input: {
      statement: "A queued order is marked Shipped after dispatch.",
      status: "draft",
      requiredRelations: { verifies: ["orders-requirement"] },
    },
    grounding: citation,
  });
  await assertLinks(kernel, criterion.id, { verifies: "orders-requirement" });
}

void test("graph.write validates structural citations, scoped keys and required targets atomically", async () => {
  const kernel = buildKernel(WORKSPACE_ID);
  await kernel.start();
  try {
    const citation = await seedSourceFile(
      kernel,
      "structural-file",
      "An order moves from Queued to Shipped.",
      "order.ts",
    );
    await seedStructuralNodes(kernel, [
      { id: "orders-machine", entityType: "state-machine" },
      { id: "other-machine", entityType: "state-machine" },
      { id: "hidden-machine", entityType: "state-machine", validFrom: "2099-01-01T00:00:00.000Z" },
      { id: "orders-requirement", entityType: "requirement", status: "active" },
    ]);
    await kernel.use(operations, async (api) => {
      const grounding = { ...citation, kind: "structural" as const };
      const input = await writeStatesAndTransition(kernel, api, grounding);
      await writeCriterionAndTestCase(kernel, api, citation);
      await checkInvalidStructures(api, grounding, input);
      await checkStructuralRollback(kernel, api, grounding, input);
    });
  } finally {
    await kernel.stop();
  }
});
