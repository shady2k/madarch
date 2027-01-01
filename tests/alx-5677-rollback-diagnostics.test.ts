import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { graph, type Graph, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { results } from "../packages/contracts/graph/src/operation-results.ts";
import type { WriteInput } from "../packages/contracts/graph/src/operations.ts";
import { operations, type OperationContext, type Operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions, safeApply } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraphOperations, graphOperations } from "../plugins/data/graph-operations/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityQuote, entityQuote } from "../plugins/entity/quote/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { allowsEntityRelation, entityReferencePolicy } from "../apps/madarch/src/entities.ts";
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

function unwrapCli(output: unknown): unknown {
  const envelope = output as { ok: boolean; data?: unknown; error?: { details?: unknown } };
  return envelope.ok ? envelope.data : (envelope.error?.details ?? output);
}

async function writeVia(client: Operations, via: "cli" | "mcp", key: string, writes: WriteInput["writes"]) {
  const result =
    via === "cli"
      ? unwrapCli(
          (
            await runCli(
              ["write", "--key", key, "--writes", JSON.stringify(writes), "--json"],
              { operations: client },
              signal(),
            )
          ).output,
        )
      : await invokeTool(client, "madarch_write", { key, writes }, signal());
  return results.write.parse(result);
}

async function readCard(client: Operations, via: "cli" | "mcp", id: string) {
  const input = { id, include: ["fields"] };
  const result =
    via === "cli"
      ? unwrapCli(
          (await runCli(["show", id, "--include", "fields", "--json"], { operations: client }, signal())).output,
        )
      : await invokeTool(client, "madarch_show", input, signal());
  const shown = results.show.parse(result);
  assert.equal(shown.status, "found");
  assert.ok(shown.fields);
  return shown.fields;
}

async function assertRevokedRecreate(g: Graph) {
  const revoked = await safeApply(
    g,
    scope,
    "revoke-uc-001",
    [{ kind: "revoke", value: { id: "node:UC-001", revokedAt: new Date().toISOString() } }],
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
function buildClientKernel(host: ReturnType<typeof createTestHost>, graphPlugin: Plugin) {
  return makeKernel([
    createMemoryGraphStorage({ graphId: scope.graphId, items: seedItems }),
    graphPlugin,
    createGraphOperations({
      resolveScope,
      onAccessChange: host.subscribe,
      atomicWrites: true,
      ownerPrefixes: ["use-case", "statement", "service", "quote", "requirement"],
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

const quoteExamples = {
  en: { report: "  Let me save drafts.  ", interpretation: "The operator can save the draft." },
  ru: { report: "  Дайте мне сохранять черновики.  ", interpretation: "Оператор может сохранить черновик." },
} as const;
type QuoteLanguage = keyof typeof quoteExamples;

function quoteProofWrites(via: string, language: QuoteLanguage, statement: string): WriteInput["writes"] {
  const { report, interpretation: text } = quoteExamples[language];
  return [
    {
      type: "quote",
      action: "create",
      label: "quote",
      input: {
        text: report,
        author: "Owner",
        context: "2026-12-30 interview",
      },
    },
    {
      type: "statement",
      action: "create",
      label: "interpretation",
      binding: { target: "requirement", field: "statement", id: "statement" },
      input: {
        name: `Interpretation via ${via}`,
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
      },
    },
    {
      type: "statement",
      action: "relation.link",
      input: { relationType: "grounded-in", fromId: statement, toId: "@local:quote:quote", evidence: "quote" },
    },
  ];
}

function quoteBatch(via: "cli" | "mcp", language: QuoteLanguage): WriteInput["writes"] {
  const statement = "@local:interpretation:statement";
  const requirement = "@local:requirement:requirement";
  return [
    ...quoteProofWrites(via, language, statement),
    {
      type: "requirement",
      action: "create",
      label: "requirement",
      input: {
        identifier: via === "cli" ? "FR-001" : "FR-002",
        statement: quoteExamples[language].interpretation,
        status: "draft",
        evidence: statement,
      },
    },
    {
      type: "requirement",
      action: "relation.link",
      input: {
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
  const writes = quoteBatch(via, language);
  const res = await writeVia(client, via, `${via}-create`, writes);
  assert.equal(res.outcome, "committed", JSON.stringify(res));
  const card = res.results?.find(({ ref }) => ref === "requirement");
  const quote = res.results?.find(({ ref }) => ref === "quote");
  const proof = res.results?.find(({ ref }) => ref === "interpretation");
  assert.ok(card && quote && proof);
  const reported = await readCard(client, via, quote.id);
  assert.equal(reported.text, quoteExamples[language].report);
  assert.equal(reported.captureVia, via);
  assert.equal(reported.reportedBy, `grant-${via}`);
  const view = await readCard(client, via, card.id);
  assert.equal(view.status, "draft");
  await assertQuoteActivation(g, client, revision, via, view, card.id, proof.id, reported);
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
async function assertImmutableQuote(g: Graph, ownerScope: Parameters<Graph["apply"]>[0], via: string, quote: GraphRow) {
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
  card: GraphRow,
  cardId: string,
  proofId: string,
  quote: GraphRow,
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
  const { version } = card;
  assert.ok(typeof version === "number");
  const writes: WriteInput["writes"] = [
    {
      type: "requirement",
      action: "update",
      input: {
        id: cardId,
        expectedVersion: version,
        patch: { status: "active" },
      },
    },
  ];
  const activation = await writeVia(client, via, `${via}-active`, writes);
  assert.equal(activation.outcome, "committed", JSON.stringify(activation));
  await assertStaleWrite(client, via, cardId, version);
  await assertActiveWithProposedQuote(client, via, proofId, cardId);
  await assertImmutableQuote(g, ownerScope, via, quote);
}

async function assertStaleWrite(client: Operations, via: "cli" | "mcp", cardId: string, version: number) {
  const stale = await writeVia(client, via, `${via}-stale`, [
    {
      type: "requirement",
      action: "update",
      input: { id: cardId, expectedVersion: version, patch: { status: "draft" } },
    },
  ]);
  assert.equal(stale.outcome, "rolled_back");
  assert.equal(stale.problems?.[0]?.code, "version_conflict");
}

async function assertActiveWithProposedQuote(client: Operations, via: "cli" | "mcp", proofId: string, cardId: string) {
  const proof = await readCard(client, via, proofId);
  assert.equal(proof.acceptance, "proposed");
  assert.equal(proof.authorKind, "agent");
  assert.equal(proof.support, "unverified");
  assert.equal((await readCard(client, via, cardId)).status, "active");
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

function makeRevokedTestKernel() {
  return makeKernel([
    createMemoryGraphStorage({
      graphId: scope.graphId,
      items: [
        {
          id: "node:UC-001",
          fact: { kind: "node", value: { id: "UC-001", entityType: "use-case", version: 1, title: "First" } },
          validFrom: "2026-01-01T00:00:00.000Z",
        },
      ],
    }),
    createGraph(() => true),
  ]);
}

void describe("ALX-5677 rollback diagnostics and agent-guide", () => {
  void it("documents the seven graph operations in the agent guide", () => {
    for (const command of ["types", "search", "show", "text", "neighbors", "impact", "write"])
      assert.ok(agentGuide.includes(`madarch ${command}`));
    assert.doesNotMatch(agentGuide, /graph\.apply-evidence/);
  });

  void it("returns typed revoked_node reason and gap when recreating a revoked node", async () => {
    const k = makeRevokedTestKernel();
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
});
