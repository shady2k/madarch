import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { graph, type Graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext, type Operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions, safeApply } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityQuote, entityQuote } from "../plugins/entity/quote/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { allowsEntityRelation, entityReferencePolicy } from "../apps/madarch/src/entities.ts";
import { fragmentDigestWithRefs } from "../plugins/data/graph/src/grounding.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { agentGuide } from "../plugins/interface/cli/src/guide.ts";
import { runCli } from "../plugins/interface/cli/src/index.ts";
import { invokeTool } from "../plugins/interface/mcp/src/tools.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const scope = { graphId: "ws-alx-5677", subject: "local", revision: "1" };
const computeStatementId = (name: string) =>
  `statement-${createHash("sha256")
    .update(JSON.stringify([name, null]))
    .digest("hex")}`;
const nodeWritePolicy = (node: Readonly<Record<string, unknown>>) =>
  node["entityType"] === "use-case" && node["status"] === "active"
    ? { fragmentField: "steps", referenceFields: [], registeredTarget: () => true, requiredRelations: [] }
    : node["entityType"] === "requirement"
      ? entityReferencePolicy(node)
      : undefined;
const signal = () => new AbortController().signal;
const resolveScope = (context: OperationContext) => ({
  graphId: context.workspaceId,
  subject: context.principal.id,
  revision: context.revision,
  ...(context.audit && { audit: context.audit }),
});
const makeKernel = (plugins: readonly Plugin[]) =>
  createKernel({
    plugins: [...plugins],
    grants: Object.fromEntries(
      plugins.map(({ manifest }) => [manifest.id, { read: manifest.requires, provide: manifest.provides }]),
    ),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });

const srcText = "The source describes a service";
const srcEvidence = {
  source: "repo",
  path: "README.md",
  commitSha: "abc123",
  verifiedAt: "2026-01-01T00:00:00.000Z",
  lineStart: 1,
  lineEnd: 1,
};
const clientPermissions = [
  "graph.read",
  "graph.write",
  "use-case.read",
  "use-case.write",
  "statement.read",
  "statement.write",
  "service.read",
  "service.write",
  "file.read",
  "quote.read",
  "quote.write",
  "requirement.read",
  "requirement.write",
];

function makeClient(ops: Operations, revision: string, via: "cli" | "mcp") {
  const client = ops.forClient?.({
    grantId: `grant-${via}`,
    via,
    principalId: "owner",
    workspaceId: scope.graphId,
    revision,
    actions: ["read", "create", "update"],
    types: ["*"],
    live: () => true,
  });
  assert.ok(client);
  return client;
}

type GapView = { code: string; entityId: string; fix: string };
type SingleView = { outcome: string; reason?: string; gaps?: GapView[] };
type BatchView = {
  outcome: string;
  failure?: { index: number; operation: string; code: string; reason?: string; gaps?: GapView[] };
};
type BatchPayload = { writes: { operation: string; input: Record<string, unknown> }[] };

function assertEvidenceBatchShape(raw: string) {
  const parsed = JSON.parse(raw) as BatchPayload;
  const first = parsed.writes[0];
  const second = parsed.writes[1];
  assert.ok(first && second);
  assert.equal(first.operation, "statement.upsert");
  assert.equal("id" in first.input, false);
  assert.equal(second.operation, "statement.relation.link");
  assert.equal(second.input["relationType"], "grounded-in");
  return parsed;
}

function assertValidExampleJson(fix: string) {
  const match = /Example: (\{.*\})\.$/.exec(fix);
  assert.ok(match?.[1], `Expected valid JSON example in fix: ${fix}`);
  assertEvidenceBatchShape(match[1]);
}

function guidePayload(raw: Record<string, string>): string {
  const match = /madarch invoke graph\.apply-evidence '([^']+)'/.exec(agentGuide);
  assert.ok(match?.[1], "Expected madarch invoke graph.apply-evidence example in agentGuide");
  let payload = match[1];
  for (const [k, v] of Object.entries(raw)) payload = payload.replaceAll(k, v);
  return payload;
}

async function runViaAdapter(client: Operations, via: "cli" | "mcp", name: string, input: unknown) {
  if (via === "cli") {
    const res = await runCli(["invoke", name, JSON.stringify(input)], { operations: client }, signal());
    assert.equal(res.exitCode, 0, JSON.stringify(res.output));
    return res.output;
  }
  return invokeTool(client, "operations.invoke", { name, input }, signal());
}

async function assertRevokedRecreate(g: Graph) {
  const created = await safeApply(
    g,
    scope,
    "create-uc-001",
    [{ kind: "node", value: { id: "UC-001", entityType: "use-case", version: 1, title: "First" } }],
    signal(),
  );
  assert.equal(created.outcome, "committed");
  const revoked = await safeApply(
    g,
    scope,
    "revoke-uc-001",
    [{ kind: "revoke", value: { id: "node:UC-001", revokedAt: "2026-01-01T00:00:00.000Z" } }],
    signal(),
  );
  assert.equal(revoked.outcome, "committed");
  const recreated = await safeApply(
    g,
    scope,
    "recreate-uc-001",
    [{ kind: "node", value: { id: "UC-001", entityType: "use-case", version: 1, title: "Second" } }],
    signal(),
  );
  assert.equal(recreated.outcome, "rolled_back");
  assert.equal(recreated.reason, "revoked_node");
  const gap = recreated.gaps?.[0];
  assert.ok(gap);
  assert.equal(gap.code, "revoked_node");
  assert.equal(gap.entityId, "node:UC-001");
  assert.match(gap.fix, /new ID/i);
}

async function assertEdgeBlocked(g: Graph) {
  const res = await safeApply(
    g,
    scope,
    "bad-edge",
    [
      { kind: "node", value: { id: "A", entityType: "use-case", version: 1 } },
      { kind: "node", value: { id: "B", entityType: "use-case", version: 1 } },
      { kind: "edge", value: { id: "e1", fromId: "A", toId: "B", relationType: "forbidden", active: true } },
    ],
    signal(),
  );
  assert.equal(res.outcome, "rolled_back");
  assert.equal(res.reason, "edge_blocked");
  const gap = res.gaps?.[0];
  assert.ok(gap);
  assert.equal(gap.code, "edge_blocked");
  assert.equal(gap.entityId, "edge:e1");
  assert.match(gap.fix, /forbidden/);
}

async function assertAdapterRefusals(ops: Operations, revision: string, via: "cli" | "mcp") {
  const client = makeClient(ops, revision, via);
  const input = {
    requestId: `single-${via}`,
    ownerId: "sys-1",
    identifier: `UC-${via.toUpperCase()}`,
    name: "Unbacked use case",
    goal: "Check rollback diagnostics",
    participants: '[{"id":"p1","label":"User"}]',
  };
  const single = (await runViaAdapter(client, via, "use-case.create", input)) as SingleView;
  assert.equal(single.outcome, "rolled_back");
  assert.ok(single.gaps?.[0]);
  assert.equal(single.gaps[0].code, "unverified_evidence");
  assert.match(single.gaps[0].fix, /graph\.apply-evidence/);
  assert.match(single.gaps[0].fix, /madarch agent-guide/);
  assert.match(single.gaps[0].fix, /SHA-256 hex of UTF-8 JSON\.stringify\(\[name, null\]\)/);
  assertValidExampleJson(single.gaps[0].fix);

  const batch = (await runViaAdapter(client, via, "graph.apply-evidence", {
    writes: [
      { operation: "use-case.create", input: { ...input, requestId: `batch-${via}`, identifier: `UC-B-${via}` } },
    ],
  })) as BatchView;
  assert.equal(batch.outcome, "rolled_back");
  assert.ok(batch.failure);
  assert.equal(batch.failure.index, 0);
  assert.equal(batch.failure.operation, "use-case.create");
  assert.equal(batch.failure.code, "rolled_back");
  assert.equal(batch.failure.gaps?.[0]?.code, "unverified_evidence");
  assertValidExampleJson(batch.failure.gaps[0].fix);
}

function assertRevokedGap(view: { reason?: string; gaps?: GapView[] }, entityId: string) {
  assert.equal(view.reason, "revoked_node");
  const gap = view.gaps?.[0];
  assert.ok(gap);
  assert.equal(gap.code, "revoked_node");
  assert.equal(gap.entityId, entityId);
}

async function assertRevokedUseCaseVia(ops: Operations, revision: string, statementId: string, via: "cli" | "mcp") {
  const client = makeClient(ops, revision, via);
  const input = {
    requestId: `create-rev-${via}`,
    ownerId: "sys-1",
    identifier: `UC-REV-${via.toUpperCase()}`,
    name: "Revoked use case",
    goal: "Verify revoked_node through adapter",
    participants: '[{"id":"p1","label":"User"}]',
  };
  const created = (await ops.invoke("use-case.create", input)) as {
    outcome: string;
    value: { entity: { id: string; version: number } };
  };
  assert.equal(created.outcome, "committed");
  const { id, version } = created.value.entity;
  const deleted = (await ops.invoke("use-case.delete", {
    requestId: `del-rev-${via}`,
    id,
    expectedVersion: version,
  })) as { outcome: string };
  assert.equal(deleted.outcome, "committed");

  const retryInput = { ...input, requestId: `recreate-${via}`, evidence: statementId };
  const single = (await runViaAdapter(client, via, "use-case.create", retryInput)) as SingleView;
  assert.equal(single.outcome, "rolled_back");
  assertRevokedGap(single, `node:${id}`);

  const batch = (await runViaAdapter(client, via, "graph.apply-evidence", {
    writes: [{ operation: "use-case.create", input: { ...retryInput, requestId: `recreate-b-${via}` } }],
  })) as BatchView;
  assert.equal(batch.outcome, "rolled_back");
  assert.ok(batch.failure);
  assert.equal(batch.failure.index, 0);
  assert.equal(batch.failure.operation, "use-case.create");
  assert.equal(batch.failure.code, "rolled_back");
  assertRevokedGap(batch.failure, `node:${id}`);
}

const seedItems = [
  {
    id: "node:sys-1",
    validFrom: "2026-01-01T00:00:00.000Z",
    fact: { kind: "node", ownerCreated: true, value: { id: "sys-1", entityType: "software-system", version: 1 } },
  },
  {
    id: "node:src-1",
    validFrom: "2026-01-01T00:00:00.000Z",
    fact: {
      kind: "node",
      value: {
        id: "src-1",
        entityType: "file",
        version: 1,
        fillMode: "deterministic",
        content: srcText,
        evidence: srcEvidence,
      },
    },
  },
  ...(["cli", "mcp"] as const).map((via) => ({
    id: `node:uc-frag-${via}`,
    validFrom: "2026-01-01T00:00:00.000Z",
    fact: {
      kind: "node",
      ownerCreated: true,
      value: {
        id: `uc-frag-${via}`,
        entityType: "use-case",
        version: 1,
        identifier: `UC-FRAG-${via.toUpperCase()}`,
        name: "Step activation",
        goal: "Check fragment gap fix",
        status: "draft",
        participants: '[{"id":"p1","label":"User"}]',
      },
    },
  })),
];
function buildClientKernel(
  host: ReturnType<typeof createTestHost>,
  graphPlugin = createGraph(() => true, nodeWritePolicy),
) {
  return makeKernel([
    createMemoryGraphStorage({ graphId: scope.graphId, items: seedItems }),
    graphPlugin,
    createGraphOperations({
      resolveScope,
      onAccessChange: host.subscribe,
      atomicWrites: true,
      ownerPrefixes: ["use-case", "statement", "service", "quote", "requirement"],
      evidenceEntityHref: ({ id, entityType }) => `#object/doc.${entityType}/${id}`,
    }),
    createEntityQuote({ resolveScope }),
    createEntityRequirement({ resolveScope }),
    createEntityUseCase({ resolveScope }),
    createEntityStatement({ resolveScope }),
    createEntityService({ resolveScope }),
    createEntityFile({ resolveScope }),
    createOperations({
      host,
      validator: createContractValidator(),
      providers: [
        { prefix: "graph", token: graphOperations, owner: "graph-operations" },
        { prefix: "use-case", token: entityUseCase, owner: "use-case" },
        { prefix: "statement", token: entityStatement, owner: "statement" },
        { prefix: "service", token: entityService, owner: "service" },
        { prefix: "quote", token: entityQuote, owner: "quote" },
        { prefix: "requirement", token: entityRequirement, owner: "requirement" },
        { prefix: "file", token: entityFile, owner: "file" },
      ],
    }),
  ]);
}

async function runGuideExampleViaCli(ops: Operations, revision: string): Promise<string> {
  const statementId = computeStatementId("proof-1");
  const digest = new Bun.CryptoHasher("sha256").update(srcText).digest("hex");
  const payload = guidePayload({
    "<statementId>": statementId,
    "<sourceId>": "src-1",
    "<source>": srcEvidence.source,
    "<path>": srcEvidence.path,
    "<sha>": srcEvidence.commitSha,
    "<iso-timestamp>": srcEvidence.verifiedAt,
    "<sha256>": digest,
  });
  const cliClient = makeClient(ops, revision, "cli");
  const guideRes = await runCli(["invoke", "graph.apply-evidence", payload], { operations: cliClient }, signal());
  assert.equal(guideRes.exitCode, 0, JSON.stringify(guideRes.output));
  assert.deepEqual(guideRes.output, { outcome: "committed" });
  return statementId;
}

function parseFragmentFix(fix: string, ucId: string, stepId: string): string {
  assert.match(fix, /madarch agent-guide/);
  assert.match(fix, /SHA-256 hex of UTF-8 JSON\.stringify\(\[name, null\]\)/);
  assert.doesNotMatch(fix, /use-case\.relation\.link|<entity>\.relation\.link/);
  const match = /Example: (\{.*\})\.$/.exec(fix);
  assert.ok(match?.[1], `Expected valid JSON example in fragment fix: ${fix}`);
  const parsed = assertEvidenceBatchShape(match[1]);
  const [first, , third] = parsed.writes;
  assert.ok(first && third);
  assert.equal(first.input["fragmentField"], "steps");
  assert.equal(first.input["fragmentStepId"], stepId);
  assert.equal(third.operation, "statement.relation.link");
  assert.equal(third.input["relationType"], "has-statement");
  assert.equal(third.input["fromId"], ucId);
  assert.equal(third.input["toId"], "<statementId>");
  assert.equal(third.input["evidence"], "<statementId>");
  return match[1];
}

function substituteFragmentProof(raw: string, proofName: string): unknown {
  const fragStatementId = computeStatementId(proofName);
  const digest = new Bun.CryptoHasher("sha256").update(srcText).digest("hex");
  const values: Record<string, string> = {
    '"proof-1"': JSON.stringify(proofName),
    '"proof-1-source"': JSON.stringify(`${proofName}-source`),
    '"proof-1-link"': JSON.stringify(`${proofName}-link`),
    "<statementId>": fragStatementId,
    "<sourceId>": "src-1",
    "<source>": srcEvidence.source,
    "<path>": srcEvidence.path,
    "<sha>": srcEvidence.commitSha,
    "<iso-timestamp>": srcEvidence.verifiedAt,
    "<sha256>": digest,
  };
  let out = raw;
  for (const [k, v] of Object.entries(values)) out = out.replaceAll(k, v);
  return JSON.parse(out);
}

async function assertFragmentActivationFixVia(
  ops: Operations,
  revision: string,
  statementId: string,
  via: "cli" | "mcp",
) {
  const client = makeClient(ops, revision, via);
  const ucId = `uc-frag-${via}`;
  const stepId = "step-1";
  const updateInput = {
    requestId: `activate-${via}`,
    id: ucId,
    expectedVersion: 1,
    patch: {
      status: "active",
      steps: JSON.stringify([{ id: stepId, order: 1, label: "Submit" }]),
      evidence: statementId,
    },
  };
  const refused = (await runViaAdapter(client, via, "use-case.update", updateInput)) as SingleView;
  assert.equal(refused.outcome, "rolled_back");
  const gap = refused.gaps?.find((g) => g.code === "unverified_evidence");
  assert.ok(gap, JSON.stringify(refused));
  assert.equal(gap.entityId, ucId);
  const rawExample = parseFragmentFix(gap.fix, ucId, stepId);
  const payload = substituteFragmentProof(rawExample, `frag-proof-${via}`);
  const applyRes = (await runViaAdapter(client, via, "graph.apply-evidence", payload)) as SingleView;
  assert.equal(applyRes.outcome, "committed", JSON.stringify(applyRes));
  const activated = (await runViaAdapter(client, via, "use-case.update", {
    ...updateInput,
    requestId: `activate-ok-${via}`,
  })) as SingleView;
  assert.equal(activated.outcome, "committed", JSON.stringify(activated));
}

function quoteGroundWrite(via: string, statement: string) {
  return {
    operation: "statement.relation.link",
    input: {
      requestId: `${via}-ground`,
      relationType: "grounded-in",
      fromId: statement,
      toId: "@local:quote:quote",
      evidence: "quote",
    },
  };
}
const quoteExamples = {
  en: { report: "  Let me save drafts.  ", interpretation: "The operator can save the draft." },
  ru: { report: "  Дайте мне сохранять черновики.  ", interpretation: "Оператор может сохранить черновик." },
} as const;
type QuoteLanguage = keyof typeof quoteExamples;

async function quoteProofWrites(via: string, language: QuoteLanguage, statement: string) {
  const { report, interpretation: text } = quoteExamples[language];
  return [
    {
      operation: "quote.create",
      label: "quote",
      input: {
        requestId: `${via}-quote`,
        text: report,
        author: "Owner",
        context: "2026-12-30 interview",
      },
    },
    {
      operation: "statement.create",
      label: "interpretation",
      input: {
        requestId: `${via}-statement`,
        name: `${via}-interpretation`,
        page: "requirements",
        order: 0,
        text,
        language,
        author: "agent",
        authorKind: "agent",
        availability: "available",
        support: "unverified",
        acceptance: "proposed",
        freshness: "fresh",
        fragmentField: "statement",
        fragmentDigest: await fragmentDigestWithRefs(text),
      },
    },
    quoteGroundWrite(via, statement),
  ];
}

async function quoteBatch(via: "cli" | "mcp", language: QuoteLanguage) {
  const statement = "@local:interpretation:statement";
  const requirement = "@local:requirement:requirement";
  return [
    ...(await quoteProofWrites(via, language, statement)),
    {
      operation: "requirement.create",
      label: "requirement",
      input: {
        requestId: `${via}-requirement`,
        identifier: via === "cli" ? "FR-001" : "FR-002",
        statement: quoteExamples[language].interpretation,
        status: "draft",
        evidence: statement,
      },
    },
    {
      operation: "requirement.relation.link",
      input: {
        requestId: `${via}-has`,
        relationType: "has-statement",
        fromId: requirement,
        toId: statement,
        evidence: statement,
      },
    },
  ];
}

async function assertQuoteDraft(
  g: Graph,
  ops: Operations,
  revision: string,
  via: "cli" | "mcp",
  language: QuoteLanguage,
) {
  const client = makeClient(ops, revision, via);
  const writes = await quoteBatch(via, language);
  const res = (await runViaAdapter(client, via, "graph.apply-evidence", { writes })) as BatchView & {
    entities?: Record<string, { id: string; href: string }>;
  };
  assert.equal(res.outcome, "committed", JSON.stringify(res));
  const card = res.entities?.["requirement"];
  const quote = res.entities?.["quote"];
  assert.ok(card && quote);
  assert.equal(card.href, `#object/doc.requirement/${card.id}`);
  const read = (await runViaAdapter(client, via, "quote.get", { id: quote.id })) as { entity: Record<string, unknown> };
  assert.equal(read.entity["text"], quoteExamples[language].report);
  assert.equal(read.entity["captureVia"], via);
  assert.equal(read.entity["reportedBy"], `grant-${via}`);
  const view = (await runViaAdapter(client, via, "requirement.get", { id: card.id })) as {
    entity: Record<string, unknown>;
  };
  assert.equal(view.entity["status"], "draft");
  const proof = res.entities?.["interpretation"];
  assert.ok(proof);
  await assertQuoteActivation(g, client, revision, via, view.entity, card.id, proof.id, read.entity);
}

async function linkQuoteRequirement(g: Graph, ownerScope: Parameters<Graph["apply"]>[0], via: string, cardId: string) {
  const linked = await safeApply(
    g,
    ownerScope,
    `${via}-parent`,
    [
      {
        kind: "edge",
        value: {
          id: `${via}-parent`,
          fromId: cardId,
          toId: "sys-1",
          relationType: "partOf",
          active: true,
        },
      },
    ],
    signal(),
  );
  assert.equal(linked.outcome, "committed");
}
async function assertImmutableQuote(
  g: Graph,
  ownerScope: Parameters<Graph["apply"]>[0],
  via: string,
  quote: Record<string, unknown>,
) {
  const immutable = await safeApply(
    g,
    ownerScope,
    `${via}-edit-quote`,
    [{ kind: "node", value: { ...quote, text: "Rewritten" } }],
    signal(),
  );
  assert.equal(immutable.outcome, "rolled_back");
}
async function assertQuoteActivation(
  g: Graph,
  client: Operations,
  revision: string,
  via: "cli" | "mcp",
  card: Record<string, unknown>,
  cardId: string,
  proofId: string,
  quote: Record<string, unknown>,
) {
  const ownerScope = {
    ...scope,
    audit: {
      via: "web" as const,
      actor: { id: "owner", name: "Owner", kind: "user" as const },
      effectivePrincipal: { id: "owner", revision, scope: { permissions: ["workspace.owner"] } },
    },
  };
  await linkQuoteRequirement(g, ownerScope, via, cardId);
  const activation = (await runViaAdapter(client, via, "graph.apply-evidence", {
    writes: [
      {
        operation: "requirement.update",
        input: {
          requestId: `${via}-active`,
          id: cardId,
          expectedVersion: card["version"],
          patch: { status: "active" },
        },
      },
    ],
  })) as BatchView;
  assert.equal(activation.outcome, "committed", JSON.stringify(activation));
  await assertActiveWithProposedQuote(client, via, proofId, cardId);
  await assertImmutableQuote(g, ownerScope, via, quote);
}

async function assertActiveWithProposedQuote(client: Operations, via: "cli" | "mcp", proofId: string, cardId: string) {
  const proof = (await runViaAdapter(client, via, "statement.get", { id: proofId })) as {
    entity: Record<string, unknown>;
  };
  assert.equal(proof.entity["acceptance"], "proposed");
  assert.equal(proof.entity["authorKind"], "agent");
  assert.equal(proof.entity["support"], "unverified");
  const active = (await runViaAdapter(client, via, "requirement.get", { id: cardId })) as {
    entity: Record<string, unknown>;
  };
  assert.equal(active.entity["status"], "active");
}

async function runClientKernel() {
  const host = createTestHost("owner", scope.graphId, clientPermissions);
  const k = buildClientKernel(host);
  await k.start();
  try {
    await k.use(operations, async (ops) => {
      const revision = host.current().revision;
      for (const via of ["cli", "mcp"] as const) await assertAdapterRefusals(ops, revision, via);
      const statementId = await runGuideExampleViaCli(ops, revision);
      for (const via of ["cli", "mcp"] as const) await assertRevokedUseCaseVia(ops, revision, statementId, via);
      for (const via of ["cli", "mcp"] as const) await assertFragmentActivationFixVia(ops, revision, statementId, via);
    });
  } finally {
    await k.stop();
  }
}

for (const language of ["en", "ru"] as const) {
  void it(`records and activates quote-backed requirements (${language}) through CLI and MCP`, async () => {
    const host = createTestHost("owner", scope.graphId, clientPermissions);
    const kernel = buildClientKernel(host, createGraph(allowsEntityRelation, entityReferencePolicy));
    await kernel.start();
    try {
      await kernel.use(graph, (g) =>
        kernel.use(operations, async (ops) => {
          for (const via of ["cli", "mcp"] as const)
            await assertQuoteDraft(g, ops, host.current().revision, via, language);
        }),
      );
    } finally {
      await kernel.stop();
    }
  });
}

void describe("ALX-5677 rollback diagnostics and agent-guide", () => {
  void it("documents graph.apply-evidence, step order, statement reuse, and valid example in agent-guide", () => {
    assert.match(agentGuide, /graph\.apply-evidence/);
    assert.match(agentGuide, /statement\s*->\s*grounded-in\s*->\s*entities\/relations/);
    assert.match(agentGuide, /reuse an already confirmed statement/i);
    assert.match(agentGuide, /SHA-256 hex of UTF-8 JSON\.stringify\(\[name, null\]\)/);
    assert.match(agentGuide, /createHash\('sha256'\)/);
    const parsed = assertEvidenceBatchShape(guidePayload({}));
    assert.equal(parsed.writes[2]?.operation, "service.upsert");
  });

  void it("returns typed revoked_node reason and gap when recreating a revoked node", async () => {
    const k = makeKernel([createMemoryGraphStorage({ graphId: scope.graphId, items: [] }), createGraph(() => true)]);
    await k.start();
    try {
      await k.use(graph, assertRevokedRecreate);
    } finally {
      await k.stop();
    }
  });

  void it("returns typed edge_blocked reason and gap when edge policy rejects a relation", async () => {
    const k = makeKernel([
      createMemoryGraphStorage({ graphId: scope.graphId, items: [] }),
      createGraph((type) => type !== "forbidden"),
    ]);
    await k.start();
    try {
      await k.use(graph, assertEdgeBlocked);
    } finally {
      await k.stop();
    }
  });

  void it(
    "executes agent-guide example via CLI and exposes reason/gaps/failure through CLI and MCP adapters",
    runClientKernel,
  );
});
