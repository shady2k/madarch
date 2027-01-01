import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";
import { graph, GRAPH_EVENTS, graphStorage } from "../packages/contracts/graph/src/index.ts";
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
type GroundingKind = Grounding["kind"];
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
const gapSchema = z.object({ code: z.string(), entityId: z.string().optional(), field: z.string().optional() });
const problemSchema = z.object({ code: z.string(), path: z.string().optional() });
const writeResultSchema = z.object({
  outcome: z.string(),
  written: z.boolean(),
  reason: z.string().optional(),
  gaps: z.array(gapSchema).optional(),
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
const groundWrite = (label: string, quoteId: string) => ({
  type: "statement",
  action: "relation.link",
  input: { relationType: "grounded-in", fromId: `@local:${label}:statement`, toId: quoteId, evidence: "quote" },
});

const assertRolledBackWith = async (
  api: Operations,
  key: string,
  payload: Record<string, unknown>,
  expected: Readonly<{ code: string; path?: string; gapField?: string }>,
) => {
  const raw = await api.invoke("graph.write", { key, ...payload });
  const res = writeResultSchema.parse(raw);
  assert.equal(res.outcome, "rolled_back", `${key}: ${JSON.stringify(raw)}`);
  assert.equal(res.written, false, `${key} must not write`);
  const matchedGap = res.gaps?.some(
    (g) => g.code === expected.code && (!expected.gapField || g.field === expected.gapField),
  );
  const matchedProblem = res.problems?.some(
    (p) => p.code === expected.code && (!expected.path || p.path === expected.path),
  );
  assert.ok(matchedGap || matchedProblem, `${key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(raw)}`);
};

const assertAbsent = async (api: Operations, op: string, field: "name" | "identifier", values: readonly string[]) => {
  const items = listItemsSchema.parse(await api.invoke(op, {})).items;
  for (const value of values) {
    assert.ok(!items.some((item) => item[field] === value), `${op} must not persist rolled-back ${field}=${value}`);
  }
};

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
    { grounding: Grounding; expected: { code: string; path?: string } }
  > = {
    "quote-ref": {
      grounding: { kind: "quote-ref", id: "quote-does-not-exist" },
      expected: { code: "statement_evidence_source_unavailable", path: "/writes/1/input" },
    },
    citation: {
      grounding: { ...citation, digest: "0".repeat(64) },
      expected: { code: "unverified_evidence" },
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
  await assertRolledBackWith(api, "matrix-bad-human-quote", { writes }, { code: "unverified_evidence" });
  await assertAbsent(api, "software-system.list", "name", ["Human Quote System"]);
  await assertAbsent(api, "statement.list", "name", ["Human quote statement"]);
}

async function assertDomainEdgeQuoteRejected(api: Operations, quoteId: string, text: string) {
  const req = (label: string, id: string, stmt: string) => ({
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
  const refines = {
    type: "requirement",
    action: "relation.link",
    input: {
      relationType: "refines",
      fromId: "@local:req1:requirement",
      toId: "@local:req2:requirement",
      evidence: "@local:s1:statement",
    },
  };
  const writes = [
    stmtWrite("s1", "Domain edge quote one", "requirement", text, "agent", { target: "req1", field: "statement" }),
    stmtWrite("s2", "Domain edge quote two", "requirement", text, "agent", { target: "req2", field: "statement" }),
    groundWrite("s1", quoteId),
    groundWrite("s2", quoteId),
    req("req1", "FR-E-1", "s1"),
    req("req2", "FR-E-2", "s2"),
    linkHs("requirement", "req1", "s1"),
    linkHs("requirement", "req2", "s2"),
    refines,
  ];
  await assertRolledBackWith(api, "matrix-bad-domain-edge-quote", { writes }, { code: "unverified_evidence" });
  await assertAbsent(api, "requirement.list", "identifier", ["FR-E-1", "FR-E-2"]);
  await assertAbsent(api, "statement.list", "name", ["Domain edge quote one", "Domain edge quote two"]);
}

async function assertForgedHasStatementRejected(api: Operations, quoteId: string, text: string) {
  const binding = { target: "sys", field: "description" };
  const writes = [
    stmtWrite("s1", "Forged statement one", "software-system", text, "agent", binding),
    stmtWrite("s2", "Forged statement two", "software-system", text, "agent", binding),
    groundWrite("s1", quoteId),
    {
      type: "software-system",
      action: "create",
      label: "sys",
      input: { name: "Forged HS System", description: text, evidence: "@local:s1:statement" },
    },
    {
      type: "software-system",
      action: "relation.link",
      input: {
        relationType: "has-statement",
        fromId: "@local:sys:software-system",
        toId: "@local:s1:statement",
        evidence: "@local:s1:statement",
      },
    },
    {
      type: "software-system",
      action: "relation.link",
      input: {
        relationType: "has-statement",
        fromId: "@local:sys:software-system",
        toId: "@local:s2:statement",
        evidence: "@local:s1:statement",
      },
    },
  ];
  await assertRolledBackWith(api, "matrix-bad-forged-has-statement", { writes }, { code: "unverified_evidence" });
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
