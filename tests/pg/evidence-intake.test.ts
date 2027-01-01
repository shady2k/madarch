import { z } from "zod";
import {
  defineEntityTestOperation,
  entityTestOperations,
  entityDetailWithEdgesReply,
} from "../../test-support/entity-test-operations.ts";
import { applyEvidence } from "../../test-support/evidence-test-operations.ts";
import { fillRun } from "../../test-support/fill-test-operations.ts";
import { statementOperations } from "../../test-support/statement-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeGraphReadRow,
  graphRow,
  graphValue,
  type GraphRow,
  type GraphValue,
  type GraphTransaction,
  type Justification,
  type Scope,
} from "../../packages/contracts/graph/src/index.ts";
import { eventsListOperation, graphOperationsClient } from "../../packages/contracts/graph/src/operations.ts";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
import { entityId } from "../../packages/entity-runtime/src/identity.ts";
import { validateEvidence } from "../../plugins/data/graph/src/evidence.ts";
import { fragmentTextDigest, sha256Hex } from "../../plugins/data/graph/src/grounding.ts";
import { seedDoc, withRoot } from "../ai-acp-accept-fx.ts";
import { authFor, invokeSc, prodKernel } from "./operation-receipts-fx.ts";

const serviceOps = entityTestOperations("service");
const roleOps = entityTestOperations("role");
const useCaseOps = entityTestOperations("use-case");
const workspaceCreate = defineEntityTestOperation("workspace.create", graphRow);
const statementUpdate = defineEntityTestOperation(statementOperations.update.name, graphRow);
const useCaseUpdate = defineEntityTestOperation("use-case.update", graphRow);
const versionReply = z.object({ entity: z.object({ version: z.number() }) });
const useCaseVersion = defineEntityTestOperation("use-case.get", versionReply);
const statementVersion = defineEntityTestOperation(statementOperations.get.name, versionReply);
const statementList = defineEntityTestOperation(
  statementOperations.list.name,
  z.object({
    total: z.number(),
    items: z.array(
      z.object({ id: z.string(), fragmentField: z.string().nullish(), fragmentDigest: z.string().nullish() }),
    ),
  }),
);
const serviceDetail = defineEntityTestOperation("service.get", entityDetailWithEdgesReply);
const serviceUpsert = defineEntityTestOperation(
  "service.upsert",
  z.object({
    outcome: z.string(),
    gaps: z.array(z.object({ code: z.string(), fix: z.string() }).and(graphRow)),
  }),
);
const batchEntities = z.record(z.string(), z.object({ id: z.string(), entityType: z.string() }).and(graphRow));
const fillStatus = z.object({ value: z.object({ status: z.string(), problems: z.array(graphValue).optional() }) });
const statementApproval = defineEntityTestOperation(
  statementOperations.get.name,
  z.object({
    entity: z.object({
      version: z.number(),
      fragmentField: z.string(),
      fragmentId: z.string().nullish(),
      fragmentStepId: z.string().nullish(),
      fragmentDigest: z.string(),
    }),
    outgoing: z.array(
      z.object({
        approvalBinding: z
          .object({ sourceId: z.string(), sourceLocator: z.string(), sourceDigest: z.string() })
          .nullish(),
      }),
    ),
  }),
);
const statementReview = defineEntityTestOperation(
  statementOperations.get.name,
  entityDetailWithEdgesReply.and(
    z.object({
      entity: z.object({
        version: z.number(),
        acceptance: z.string(),
        authorKind: z.string(),
        ownerApproved: z.boolean(),
      }),
    }),
  ),
);

void test("fill.agent persists a verified proposal with its statement on PostgreSQL", { timeout: 20000 }, () =>
  withRoot(async () => {
    const workspace = crypto.randomUUID();
    let sourceId = "";
    const { k, host } = prodKernel(workspace, () => sourceId, false, ["graph.apply", "workspace.owner"]);
    await k.start();
    try {
      await seedDoc(k);
      await k.use(operations, async (ops) => {
        const { node, write } = evidenceFixture(ops);
        const sysId = await entityId("software-system", ["Core system", null]);
        assert.deepEqual(await write(node(sysId, "software-system", { name: "Core system", createdBy: "local" })), {
          outcome: "committed",
        });
      });
      sourceId = "missing-source";
      const rejected = fillStatus.parse(
        await invokeSc(k, host, authFor(workspace, crypto.randomUUID()), fillRun.name, {
          source: { kind: "git-repo", revision: "HEAD" },
          producers: ["agent"],
        }),
      );
      assert.notEqual(rejected.value.status, "completed");
      await k.use(operations, async (ops) => {
        assert.equal((await statementList.call(ops, {})).total, 0);
        assert.equal((await serviceOps.list.call(ops, {})).total, 0);
      });
      sourceId = await seedDoc(k);
      const result = fillStatus.parse(
        await invokeSc(k, host, authFor(workspace, crypto.randomUUID()), fillRun.name, {
          source: { kind: "git-repo", revision: "HEAD" },
          producers: ["agent"],
        }),
      );
      assert.equal(result.value.status, "completed", JSON.stringify(result.value.problems));
      await k.use(operations, async (ops) => {
        const services = await serviceOps.list.call(ops, {});
        const statements = await statementList.call(ops, {});
        assert.equal(services.total, 1);
        assert.ok(statements.total >= 1);
        const svc = services.items[0];
        assert.ok(svc);
        assert.equal(svc.purpose, "Provides chunked service");
        const purposeDigest = await fragmentTextDigest(svc.purpose);
        const purposeStmt = statements.items.find(
          (st) => st.fragmentField === "purpose" && st.fragmentDigest === purposeDigest,
        );
        assert.ok(purposeStmt, "expected statement bound to purpose with matching fragmentDigest");
        const detail = await serviceDetail.call(ops, { id: svc.id });
        assert.ok(
          detail.outgoing.some((e) => e.relationType === "has-statement" && e.toId === purposeStmt.id),
          "expected service -> has-statement -> statement edge",
        );
        assert.ok(
          detail.outgoing.some((e) => e.relationType === "service-system"),
          "expected service -> service-system -> software-system edge",
        );
      });
    } finally {
      await k.stop();
    }
  }),
);

async function sourceEvidence(ops: Operations, sourceId: string) {
  const found = await graphOperationsClient(ops).text({ id: sourceId, lineStart: 1, lineEnd: 1 });
  assert.equal(found.status, "found");
  return {
    source: found.evidence["source"],
    path: found.evidence["path"],
    commitSha: found.evidence["commitSha"],
    verifiedAt: found.evidence["verifiedAt"],
    lineStart: found.evidence["lineStart"],
    lineEnd: found.evidence["lineStart"],
    digest: new Bun.CryptoHasher("sha256").update(found.text).digest("hex"),
  };
}
function groundingWrites(via: string, name: string, sourceId: string, evidence: GraphRow) {
  const proof = "@local:proof:statement";
  return [
    {
      operation: "statement.upsert",
      label: "proof",
      input: {
        requestId: name,
        name,
        page: "fill",
        section: null,
        order: 0,
        text: "The source describes a service",
        language: "en",
        author: via,
        authorKind: "agent",
        availability: "available",
        support: "supported",
        acceptance: "proposed",
        freshness: "fresh",
        staleReason: null,
      },
    },
    {
      operation: "statement.relation.link",
      input: {
        requestId: `${name}-source`,
        relationType: "grounded-in",
        fromId: proof,
        toId: sourceId,
        evidence,
      },
    },
  ] satisfies [GraphRow, GraphRow];
}

async function scenarioWrites(name: string, ownerId: string) {
  const proof = "@local:proof:statement";
  const role = "@local:actor:role";
  const uc = "@local:scenario:use-case";
  const goal = "Describe a workflow";
  const goalProof = "@local:goal-proof:statement";
  return [
    {
      operation: "statement.upsert",
      label: "goal-proof",
      input: {
        requestId: `${name}-goal-proof`,
        name: `${name}-goal`,
        page: "fill",
        section: null,
        order: 1,
        text: goal,
        language: "en",
        author: "agent",
        authorKind: "agent",
        availability: "available",
        support: "supported",
        acceptance: "proposed",
        freshness: "fresh",
        staleReason: null,
        fragmentField: "goal",
        fragmentId: "goal",
        fragmentDigest: await fragmentTextDigest(goal),
      },
    },
    {
      operation: "role.upsert",
      label: "actor",
      input: { requestId: `${name}-actor`, name, evidence: proof, requiredRelations: { partOf: [ownerId] } },
    },
    {
      operation: "role.relation.link",
      input: {
        requestId: `${name}-actor-has`,
        relationType: "has-statement",
        fromId: role,
        toId: proof,
        evidence: proof,
      },
    },
    {
      operation: "use-case.create",
      label: "scenario",
      input: {
        requestId: `${name}-scenario`,
        identifier: `UC-${name}`,
        name,
        goal,
        ownerId,
        ownerEvidence: proof,
        evidence: proof,
        participants: JSON.stringify([{ id: "actor", label: "Actor", targetRef: role }]),
        status: "draft",
      },
    },
    {
      operation: "use-case.relation.link",
      input: {
        requestId: `${name}-primary`,
        relationType: "primaryActor",
        fromId: uc,
        toId: role,
        evidence: proof,
      },
    },
    {
      operation: "use-case.relation.link",
      input: {
        requestId: `${name}-uc-has`,
        relationType: "has-statement",
        fromId: uc,
        toId: goalProof,
        evidence: goalProof,
      },
    },
  ];
}
function asRow(value: GraphValue | undefined): GraphRow | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

async function assertBatchReceipt(ops: Operations, name: string) {
  const receipts = await eventsListOperation.call(ops, { topic: "operation.receipt" });
  const payload = receipts.items
    .map(({ payload }) => asRow(payload))
    .find((row) => {
      const writes = asRow(row?.args)?.writes;
      return row?.outcome === "committed" && Array.isArray(writes) && JSON.stringify(writes).includes(name);
    });
  assert.ok(payload, "expected a committed batch receipt");
  assert.equal(payload.operation, applyEvidence.name);
}

async function assertClientBatch(
  ops: Operations,
  host: ReturnType<typeof prodKernel>["host"],
  workspace: string,
  sourceId: string,
  evidence: GraphRow,
  via: string,
  ownerId: string,
) {
  const client = ops.forClient?.({
    grantId: via,
    via,
    principalId: host.current().principal.id,
    workspaceId: workspace,
    revision: host.current().revision,
    actions: ["read", "create", "update"],
    types: ["*"],
    live: () => true,
  });
  assert.ok(client);
  const name = `proof-${via}`;
  const grounding = groundingWrites(via, name, sourceId, evidence);
  const scenario = await scenarioWrites(name, ownerId);
  const goalGround = {
    operation: "statement.relation.link",
    input: {
      requestId: `${name}-goal-source`,
      relationType: "grounded-in",
      fromId: "@local:goal-proof:statement",
      toId: sourceId,
      evidence,
    },
  };
  const writes = [...grounding, scenario[0]!, goalGround, ...scenario.slice(1)];
  await assertRejectedWrites(client, grounding, writes, name);
  const count = via === "cli" ? 0 : 1;
  assert.equal((await statementList.call(ops, {})).total, count * 2);
  assert.equal((await roleOps.list.call(ops, {})).total, count);
  assert.equal((await useCaseOps.list.call(ops, {})).total, count);
  await assertCommittedWrites(ops, client, writes);
  await assertBatchReceipt(ops, name);
}

type BatchClient = Pick<Operations, "invoke">;
type BatchWrites = readonly (
  | ReturnType<typeof groundingWrites>[number]
  | Awaited<ReturnType<typeof scenarioWrites>>[number]
)[];

async function assertRejectedWrites(
  client: BatchClient,
  grounding: ReturnType<typeof groundingWrites>,
  writes: BatchWrites,
  name: string,
) {
  const unsupported = { operation: serviceUpsert.name, input: { requestId: `${name}-bad`, name: "unsupported" } };
  const denied = await serviceUpsert.call(client, unsupported.input);
  assert.equal(denied.outcome, "rolled_back");
  assert.ok(denied.gaps[0]);
  assert.equal(denied.gaps[0].code, "unverified_evidence");
  assert.match(denied.gaps[0].fix, /grounded-in/);
  assert.deepEqual(await applyEvidence.call(client, { writes: [...writes, unsupported] }), {
    outcome: "rolled_back",
    failure: { index: writes.length, operation: unsupported.operation, code: "rolled_back", gaps: denied.gaps },
  });
  const wrongReferences = [
    { writes: [grounding[1], grounding[0]], index: 0, code: "unresolved_local_reference" },
    { writes: [grounding[0], grounding[0]], index: 1, code: "duplicate_local_label" },
    {
      writes: [grounding[0], { operation: "role.upsert", input: { evidence: "@local:proof:role" } }],
      index: 1,
      code: "local_reference_type_mismatch",
    },
  ];
  for (const invalid of wrongReferences) {
    assert.deepEqual(await applyEvidence.call(client, { writes: invalid.writes }), {
      outcome: "rolled_back",
      failure: { index: invalid.index, operation: invalid.writes[invalid.index]?.operation, code: invalid.code },
    });
  }
}

async function assertCommittedWrites(ops: Operations, client: BatchClient, writes: BatchWrites) {
  const applied = await applyEvidence.call(client, { writes: [...writes] });
  assert.equal(applied.outcome, "committed", JSON.stringify(applied));
  const entities = batchEntities.parse(applied.entities);
  assert.deepEqual(Object.keys(entities), ["proof", "goal-proof", "actor", "scenario"]);
  const { proof, actor, scenario } = entities;
  assert.ok(proof && actor && scenario);
  assert.equal(proof.entityType, "statement");
  assert.equal(actor.entityType, "role");
  assert.equal(scenario.entityType, "use-case");
  const graph = await graphOperationsClient(ops).read({});
  const facts = graph.items.map((item) => {
    const row = decodeGraphReadRow(item);
    assert.ok(row, "expected a graph fact in the read result");
    return row.fact;
  });
  assert.ok(
    facts.some(
      ({ kind, value }) =>
        kind === "edge" &&
        value.relationType === "primaryActor" &&
        value.fromId === scenario.id &&
        value.toId === actor.id,
    ),
  );
  const useCase = facts.find(({ kind, value }) => kind === "node" && value.id === scenario.id);
  assert.equal(useCase?.value.participants, JSON.stringify([{ id: "actor", label: "Actor", targetRef: actor.id }]));
  assert.deepEqual(await applyEvidence.call(client, { writes: [...writes] }), applied);
}

async function seedEvidenceWorkspace(ops: Operations, workspace: string) {
  const ownerId = "owner-system";
  const { node, write } = evidenceFixture(ops);
  assert.match(
    JSON.stringify(
      await workspaceCreate.call(ops, {
        id: workspace,
        name: "Evidence intake",
        plugins: ["role", "use-case", "service", "statement", "file", "software-system", "symbol", "repository"],
      }),
    ),
    /committed/,
  );
  assert.deepEqual(await write(node(ownerId, "software-system", { name: "Owner system", createdBy: "local" })), {
    outcome: "committed",
  });
  return ownerId;
}

void test("client batches roll back a verified parent when their last fact lacks evidence", { timeout: 20000 }, () =>
  withRoot(async () => {
    const workspace = crypto.randomUUID();
    const permissions = [
      "events.audit.read",
      "workspace.owner",
      "workspace.write",
      "graph.apply",
      "role.read",
      "role.write",
      "use-case.read",
      "use-case.write",
    ];
    const { k, host } = prodKernel(workspace, () => "", false, permissions);
    await k.start();
    try {
      const sourceId = await seedDoc(k);
      await k.use(operations, async (ops) => {
        const evidence = await sourceEvidence(ops, sourceId);
        const ownerId = await seedEvidenceWorkspace(ops, workspace);
        for (const via of ["cli", "mcp"])
          await assertClientBatch(ops, host, workspace, sourceId, evidence, via, ownerId);
      });
    } finally {
      await k.stop();
    }
  }),
);

async function verifyParticipantTargets(ops: Operations) {
  const { node, write } = evidenceFixture(ops);
  const uc = (id: string, status: string, participants: readonly GraphRow[]) =>
    write(node(id, "use-case", { status, participants: JSON.stringify(participants) }));
  for (const [id, type] of [
    ["role-actor", "role"],
    ["persona-actor", "persona"],
    ["sys-actor", "software-system"],
    ["repo-target", "repository"],
    ["file-target", "file"],
  ] as const) {
    assert.deepEqual(await write(node(id, type)), { outcome: "committed" });
  }
  assert.deepEqual(
    await uc("valid-draft", "draft", [
      { id: "r", label: "Role", targetRef: "role-actor" },
      { id: "p", label: "Persona", targetRef: "persona-actor" },
      { id: "s", label: "System", targetRef: "sys-actor" },
    ]),
    { outcome: "committed" },
  );
  const missingRef = JSON.stringify(await uc("no-ref", "draft", [{ id: "actor", label: "Actor" }]));
  assert.match(missingRef, /invalid_target_ref/);
  assert.match(missingRef, /Provide targetRef/);
  assert.match(
    JSON.stringify(await uc("blank-ref", "draft", [{ id: "actor", label: "Actor", targetRef: "  " }])),
    /invalid_target_ref/,
  );
  const repoRef = JSON.stringify(
    await uc("repo-ref", "draft", [{ id: "actor", label: "Repo", targetRef: "repo-target" }]),
  );
  assert.match(repoRef, /invalid_target_ref/);
  assert.match(repoRef, /repository/);
  const fileRef = JSON.stringify(
    await uc("file-ref", "draft", [{ id: "actor", label: "File", targetRef: "file-target" }]),
  );
  assert.match(fileRef, /invalid_target_ref/);
  assert.match(fileRef, /file/);
  assert.match(
    JSON.stringify(await uc("bad-draft", "draft", [{ id: "actor", label: "Actor", targetRef: "missing" }])),
    /invalid_target_ref/,
  );
  assert.match(
    JSON.stringify(await uc("active", "active", [{ id: "actor", label: "Actor", targetRef: "role-actor" }])),
    /missing_relation/,
  );
}

void test(
  "graph writes require participant targetRef and allow only role, persona, or software-system",
  { timeout: 20000 },
  () =>
    withRoot(async () => {
      const { k } = prodKernel(crypto.randomUUID(), () => "", false, [
        "graph.apply",
        "workspace.owner",
        "use-case.read",
        "use-case.write",
      ]);
      await k.start();
      try {
        await k.use(operations, verifyParticipantTargets);
      } finally {
        await k.stop();
      }
    }),
);

function evidenceFixture(ops: Operations) {
  const node = (id: string, entityType: string, fields: GraphRow = {}) => ({
    kind: "node",
    value: { id, entityType, ...fields },
  });
  const edge = (fromId: string, relationType: string, toId: string, fields: GraphRow = {}) => ({
    kind: "edge",
    value: { id: `${fromId}:${relationType}:${toId}`, fromId, toId, relationType, active: true, ...fields },
  });
  const write = (...facts: (ReturnType<typeof node> | ReturnType<typeof edge>)[]) =>
    graphOperationsClient(ops).apply({
      requestId: crypto.randomUUID(),
      changes: facts.map((fact) => ({
        kind: "support",
        value: {
          id: `${fact.kind}:${fact.value.id}`,
          fact,
          validFrom: new Date().toISOString(),
        },
      })),
    });
  const activate = (id: string, step: string) =>
    write(
      node(id, "use-case", {
        version: 1,
        identifier: `UC-${id}`,
        name: id,
        status: "active",
        goal: "Reviewed goal",
        participants: JSON.stringify([{ id: "actor", label: "Role", targetRef: "role-1" }]),
        steps: JSON.stringify([{ id: step, label: step }]),
      }),
      edge(id, "primaryActor", "role-1"),
      edge(id, "doc.use-case-system", "system-1"),
      edge(id, "has-statement", "goal-proof"),
      edge(id, "has-statement", "proof-1"),
    );
  return { node, edge, write, activate };
}
void test("typed graph operations read the evidence of a persisted source", { timeout: 20000 }, () =>
  withRoot(async () => {
    const { k } = prodKernel(crypto.randomUUID(), () => "", false, ["graph.apply", "workspace.owner"]);
    await k.start();
    try {
      await k.use(operations, async (ops) => {
        const { node, write } = evidenceFixture(ops);
        const text = "Reviewed source excerpt";
        const evidence = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
        assert.deepEqual(
          await write(node("doc-typed", "file", { fillMode: "deterministic", content: text, evidence })),
          { outcome: "committed" },
        );
        const { items } = await graphOperationsClient(ops).read({ ids: ["node:doc-typed"] });
        assert.equal(items.length, 1);
        assert.equal(decodeGraphReadRow(items[0])?.fact.value.content, text);
        const provenance = await sourceEvidence(ops, "doc-typed");
        assert.equal(provenance.path, evidence.path);
        assert.equal(provenance.digest, await sha256Hex(text));
      });
    } finally {
      await k.stop();
    }
  }),
);

async function seedGroundedProof(
  node: ReturnType<typeof evidenceFixture>["node"],
  edge: ReturnType<typeof evidenceFixture>["edge"],
  write: ReturnType<typeof evidenceFixture>["write"],
) {
  const srcText = "Reviewed step excerpt";
  const ev = { source: "repo", path: "README.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const [srcDigest, fragDigest, goalDigest] = await Promise.all([
    sha256Hex(srcText),
    fragmentTextDigest("reviewed"),
    fragmentTextDigest("Reviewed goal"),
  ]);
  const ground = (id: string) => edge(id, "grounded-in", "doc-1", { evidence: { ...ev, digest: srcDigest } });
  assert.deepEqual(
    await write(
      node("doc-1", "file", { fillMode: "deterministic", content: srcText, evidence: ev }),
      node("role-1", "role"),
      node("system-1", "software-system"),
      node("goal-proof", "statement", {
        name: "Goal proof",
        version: 1,
        text: "Reviewed goal",
        authorKind: "person",
        acceptance: "proposed",
        freshness: "fresh",
        fragmentField: "goal",
        fragmentId: "goal",
        fragmentDigest: goalDigest,
      }),
      ground("goal-proof"),
      node("proof-1", "statement", {
        name: "Proof",
        version: 1,
        text: "Reviewed text",
        authorKind: "person",
        acceptance: "proposed",
        freshness: "fresh",
        fragmentField: "steps",
        fragmentStepId: "reviewed",
        fragmentDigest: fragDigest,
      }),
      ground("proof-1"),
    ),
    { outcome: "committed" },
  );
}

async function readApprovalPair(ops: Operations, stmtId: string, entityId: string) {
  const detail = await statementApproval.call(ops, { id: stmtId });
  const binding = detail.outgoing.find((e) => e.approvalBinding)?.approvalBinding;
  assert.ok(binding, "expected server-computed approvalBinding on grounded-in edge");
  return {
    entityId,
    fragmentField: detail.entity.fragmentField,
    fragmentId: detail.entity.fragmentId ?? detail.entity.fragmentStepId ?? detail.entity.fragmentField,
    fragmentDigest: detail.entity.fragmentDigest,
    ...binding,
    statementVersion: detail.entity.version,
  };
}
async function verifyVersionedApproval(ops: Operations) {
  const { node, edge, write, activate } = evidenceFixture(ops);
  await seedGroundedProof(node, edge, write);
  const review = (expectedVersion: number, patch: GraphRow, expectedApproval?: GraphRow) =>
    statementUpdate.call(ops, {
      requestId: crypto.randomUUID(),
      id: "proof-1",
      expectedVersion,
      patch,
      ...(expectedApproval ? { expectedApproval } : {}),
    });
  // Approving standalone statement BEFORE has-statement MUST NOT verify a card after attaching
  assert.match(JSON.stringify(await review(1, { acceptance: "accepted" })), /committed/);
  assert.match(JSON.stringify(await activate("reviewed-step", "reviewed")), /unverified_evidence/);
  // Seed reviewed-step as draft linked to proof-1, then approve with exact expectedApproval pair
  assert.deepEqual(
    await write(
      node("reviewed-step", "use-case", {
        version: 1,
        identifier: "UC-reviewed-step",
        name: "reviewed-step",
        status: "draft",
        goal: "Reviewed goal",
        participants: JSON.stringify([{ id: "actor", label: "Role", targetRef: "role-1" }]),
        steps: JSON.stringify([{ id: "reviewed", label: "reviewed" }]),
      }),
      edge("reviewed-step", "primaryActor", "role-1"),
      edge("reviewed-step", "doc.use-case-system", "system-1"),
      edge("reviewed-step", "has-statement", "goal-proof"),
      edge("reviewed-step", "has-statement", "proof-1"),
    ),
    { outcome: "committed" },
  );
  const pair1 = await readApprovalPair(ops, "proof-1", "reviewed-step");
  assert.match(JSON.stringify(await review(2, { acceptance: "accepted" }, pair1)), /committed/);
  assert.match(JSON.stringify(await activate("wrong-step", "other")), /unverified_evidence/);
  // Cross-card reuse of an approval stamped for reviewed-step MUST be rejected
  assert.match(JSON.stringify(await activate("approved-again", "reviewed")), /unverified_evidence/);
  // Activating the bound draft card succeeds
  assert.match(
    JSON.stringify(
      await useCaseUpdate.call(ops, {
        requestId: crypto.randomUUID(),
        id: "reviewed-step",
        expectedVersion: 1,
        patch: { status: "active" },
      }),
    ),
    /committed/,
  );
  // Editing proof text invalidates approval; renewing with exact pair re-enables reviewed-step only
  assert.match(JSON.stringify(await review(3, { text: "Edited after approval" })), /committed/);
  assert.match(JSON.stringify(await activate("edited-step", "reviewed")), /unverified_evidence/);
  const pair2 = await readApprovalPair(ops, "proof-1", "reviewed-step");
  assert.match(JSON.stringify(await review(4, { acceptance: "accepted", freshness: "fresh" }, pair2)), /committed/);
  assert.match(JSON.stringify(await activate("approved-again-2", "reviewed")), /unverified_evidence/);
  const current = await useCaseVersion.call(ops, { id: "reviewed-step" });
  assert.match(
    JSON.stringify(
      await useCaseUpdate.call(ops, {
        requestId: crypto.randomUUID(),
        id: "reviewed-step",
        expectedVersion: current.entity.version,
        patch: { status: "active" },
      }),
    ),
    /committed/,
  );
  // Replace grounded-in evidence after reading pair -> stale expectedApproval MUST roll back on PG
  const stalePair = await readApprovalPair(ops, "proof-1", "reviewed-step");
  const src2 = "Replacement source excerpt";
  const ev2 = { source: "repo", path: "docs/b.md", commitSha: "abc1234", lineStart: 1, lineEnd: 1 };
  const d2 = await sha256Hex(src2);
  assert.deepEqual(
    await graphOperationsClient(ops).apply({
      requestId: crypto.randomUUID(),
      changes: [
        { kind: "revoke", value: { id: "edge:proof-1:grounded-in:doc-1", revokedAt: new Date().toISOString() } },
        {
          kind: "support",
          value: {
            id: "node:doc-2",
            fact: node("doc-2", "file", { fillMode: "deterministic", content: src2, evidence: ev2 }),
            validFrom: new Date().toISOString(),
          },
        },
        {
          kind: "support",
          value: {
            id: "edge:proof-1:grounded-in:doc-2",
            fact: edge("proof-1", "grounded-in", "doc-2", { evidence: { ...ev2, digest: d2 } }),
            validFrom: new Date().toISOString(),
          },
        },
      ],
    }),
    { outcome: "committed" },
  );
  const staleAfter = await statementVersion.call(ops, { id: "proof-1" });
  const staleRes = await review(staleAfter.entity.version, { acceptance: "accepted", freshness: "fresh" }, stalePair);
  assert.equal(staleRes.outcome, "rolled_back");
}
void test("owner approval applies only to the statement step and its approved version", { timeout: 20000 }, () =>
  withRoot(async () => {
    const { k } = prodKernel(crypto.randomUUID(), () => "", false, [
      "graph.apply",
      "workspace.owner",
      "use-case.read",
      "use-case.write",
    ]);
    await k.start();
    try {
      await k.use(operations, verifyVersionedApproval);
    } finally {
      await k.stop();
    }
  }),
);

const EPOCH = "1970-01-01T00:00:00.000Z";
const nodeRow = (id: string, value: GraphRow, extra: GraphRow = {}): Justification => ({
  id: `node:${id}`,
  validFrom: EPOCH,
  fact: { kind: "node", ...extra, value: { id, ...value } },
});
const edgeRow = (fromId: string, relationType: string, toId: string, ev?: GraphValue): Justification => ({
  id: `edge:${fromId}:${relationType}:${toId}`,
  validFrom: EPOCH,
  fact: {
    kind: "edge",
    value: {
      id: `${fromId}:${relationType}:${toId}`,
      fromId,
      toId,
      relationType,
      active: true,
      ...(ev !== undefined ? { evidence: ev } : {}),
    },
  },
});
const memTx = (stored: readonly Justification[]): GraphTransaction => {
  const byId = new Map(stored.map((r) => [r.id, r]));
  return {
    getByIds: (ids) =>
      Promise.resolve(
        ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [row] : [];
        }),
      ),
    liveEdges: (id) =>
      Promise.resolve(
        stored.filter((r) => {
          const fact = decodeGraphReadRow(r)?.fact;
          return fact?.kind === "edge" && !r.revokedAt && (fact.value.fromId === id || fact.value.toId === id);
        }),
      ),
    receipt: () => Promise.resolve(undefined),
    upsert: () => Promise.resolve(),
    record: () => Promise.resolve(),
  };
};
const agentScope = (workspace = "ws-1"): Scope => ({
  graphId: workspace,
  subject: "mcp-agent",
  revision: "1",
  audit: {
    actor: { kind: "agent", id: "grant-1", name: "MCP client" },
    via: "mcp",
    effectivePrincipal: { id: "local", revision: "1", scope: { permissions: ["graph.write"] } },
  },
});

const ownerFixtureNodes = () => [
  nodeRow("madarch-legacy", { entityType: "software-system", name: "madarch", createdBy: "local" }),
  nodeRow(
    "sys-owner",
    { entityType: "software-system", name: "Owner system", createdBy: "owner-user" },
    { ownerCreated: true },
  ),
  nodeRow("agent-role", { entityType: "role", name: "Agent role", evidence: "stmt-1" }),
  nodeRow("agent-ungrounded", { entityType: "role", name: "Ungrounded", fillMode: "agent", createdBy: "MCP client" }),
  nodeRow("stmt-person", {
    entityType: "statement",
    version: 1,
    authorKind: "person",
    acceptance: "proposed",
    createdBy: "local",
  }),
];
function ownerGraphFixtures() {
  const srcText = "The source defines a system";
  const digest = new Bun.CryptoHasher("sha256").update(srcText).digest("hex");
  const ev = { source: "repo", path: "README.md", commitSha: "abc123", lineStart: 1, lineEnd: 1 };
  const ground = edgeRow("stmt-1", "grounded-in", "src-1", { ...ev, digest });
  return {
    stored: [
      nodeRow("src-1", { entityType: "file", fillMode: "deterministic", content: srcText, evidence: ev }),
      nodeRow("stmt-1", { entityType: "statement", authorKind: "agent", acceptance: "proposed" }),
      ground,
      ...ownerFixtureNodes(),
    ],
  };
}

void test("confirmed() accepts owner/human nodes and keeps agent/statement checks strict", async () => {
  const { stored } = ownerGraphFixtures();
  const tx = memTx(stored);
  const scope = agentScope();
  // Positive: legacy createdBy: "local" and server-stamped fact.ownerCreated as target and source
  assert.deepEqual(
    await validateEvidence(tx, scope, [edgeRow("agent-role", "partOf", "madarch-legacy", "stmt-1")], false),
    [],
  );
  assert.deepEqual(
    await validateEvidence(tx, scope, [edgeRow("madarch-legacy", "hasPart", "agent-role", "stmt-1")], false),
    [],
  );
  assert.deepEqual(
    await validateEvidence(tx, scope, [edgeRow("agent-role", "partOf", "sys-owner", "stmt-1")], false),
    [],
  );
  assert.deepEqual(
    await validateEvidence(tx, scope, [edgeRow("sys-owner", "hasPart", "agent-role", "stmt-1")], false),
    [],
  );
  // Negative: edge without grounded statement rejected even to owner node
  assert.equal(
    (await validateEvidence(tx, scope, [edgeRow("agent-role", "partOf", "madarch-legacy")], false))[0]?.code,
    "unverified_evidence",
  );
  // Negative: agent forging createdBy: "local" without evidence is rejected
  const forged = nodeRow("forged-local", { entityType: "role", createdBy: "local" });
  assert.equal((await validateEvidence(tx, scope, [forged], false))[0]?.code, "unverified_evidence");
  // Negative: ungrounded agent node and unaccepted person statement rejected even with grounded edge statement
  assert.equal(
    (await validateEvidence(tx, scope, [edgeRow("agent-role", "partOf", "agent-ungrounded", "stmt-1")], false))[0]
      ?.code,
    "unverified_evidence",
  );
  assert.equal(
    (await validateEvidence(tx, scope, [edgeRow("agent-role", "partOf", "stmt-person", "stmt-1")], false))[0]?.code,
    "unverified_evidence",
  );
});

async function verifyWriteFactOwnerCreated(ops: Operations) {
  const apply = (id: string, value: GraphRow, extra: GraphRow = {}) =>
    graphOperationsClient(ops).apply({
      requestId: crypto.randomUUID(),
      changes: [
        {
          kind: "support",
          value: {
            id: `node:${id}`,
            validFrom: new Date().toISOString(),
            fact: { kind: "node", ...extra, value: { id, ...value } },
          },
        },
      ],
    });
  assert.deepEqual(await apply("sys-pg", { entityType: "software-system", createdBy: "owner-user" }), {
    outcome: "committed",
  });
  assert.match(
    JSON.stringify(await apply("forged-pg", { entityType: "role", fillMode: "agent" }, { ownerCreated: true })),
    /unverified_evidence/,
  );
}

void test(
  "writeFact strips client-supplied ownerCreated on PostgreSQL and preserves owner stamping",
  { timeout: 20000 },
  () =>
    withRoot(async () => {
      const { k } = prodKernel(crypto.randomUUID(), () => "", false, [
        "graph.apply",
        "workspace.owner",
        "use-case.read",
        "use-case.write",
      ]);
      await k.start();
      try {
        await k.use(operations, verifyWriteFactOwnerCreated);
      } finally {
        await k.stop();
      }
    }),
);

const typedStmt = (name: string, text: string, field: string, digest: string, order: number) => ({
  requestId: `typed-${name}`,
  name: `typed-${name}`,
  page: "fill",
  section: null,
  order,
  text,
  language: "en",
  author: "agent",
  authorKind: "agent",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
  staleReason: null,
  fragmentField: field,
  fragmentId: field,
  fragmentDigest: digest,
});

function typedGroundEdge(requestId: string, fromId: string, toId: string, evidence: GraphRow) {
  return {
    operation: "statement.relation.link",
    input: { requestId, relationType: "grounded-in", fromId, toId, evidence },
  };
}

function typedRoleWrites(summary: string, digest: string, sourceId: string, evidence: GraphRow, ownerId: string) {
  const [proof, role] = ["@local:role-proof:statement", "@local:typed-role:role"];
  return [
    { operation: "statement.upsert", label: "role-proof", input: typedStmt("role-sum", summary, "summary", digest, 0) },
    typedGroundEdge("typed-role-ground", proof, sourceId, evidence),
    {
      operation: "role.upsert",
      label: "typed-role",
      input: {
        requestId: "typed-role",
        name: "Fulfillment Lead",
        summary,
        status: "active",
        evidence: proof,
        requiredRelations: { partOf: [ownerId] },
      },
    },
    {
      operation: "role.relation.link",
      input: { requestId: "typed-role-has", relationType: "has-statement", fromId: role, toId: proof, evidence: proof },
    },
  ];
}

function typedUseCaseWrites(goal: string, digest: string, sourceId: string, evidence: GraphRow, ownerId: string) {
  const [proof, role, uc] = ["@local:uc-proof:statement", "@local:typed-role:role", "@local:typed-uc:use-case"];
  return [
    { operation: "statement.upsert", label: "uc-proof", input: typedStmt("uc-goal", goal, "goal", digest, 1) },
    typedGroundEdge("typed-uc-ground", proof, sourceId, evidence),
    {
      operation: "use-case.create",
      label: "typed-uc",
      input: {
        requestId: "typed-uc",
        identifier: "UC-TYPED-1",
        name: "Ship order",
        goal,
        ownerId,
        ownerEvidence: proof,
        evidence: proof,
        status: "draft",
        participants: JSON.stringify([{ id: "actor", label: "Fulfillment Lead", targetRef: role }]),
      },
    },
    {
      operation: "use-case.relation.link",
      input: { requestId: "typed-uc-actor", relationType: "primaryActor", fromId: uc, toId: role, evidence: proof },
    },
    {
      operation: "use-case.relation.link",
      input: { requestId: "typed-uc-has", relationType: "has-statement", fromId: uc, toId: proof, evidence: proof },
    },
    {
      operation: "use-case.update",
      input: { requestId: "typed-uc-active", id: uc, expectedVersion: 1, patch: { status: "active" } },
    },
  ];
}

async function buildTypedAgentBatchWrites(sourceId: string, evidence: GraphRow, ownerId: string) {
  const [roleSummary, ucGoal] = ["Coordinates order fulfillment", "Ship a paid order"];
  const [roleDigest, ucDigest] = await Promise.all([fragmentTextDigest(roleSummary), fragmentTextDigest(ucGoal)]);
  return [
    ...typedRoleWrites(roleSummary, roleDigest, sourceId, evidence, ownerId),
    ...typedUseCaseWrites(ucGoal, ucDigest, sourceId, evidence, ownerId),
  ];
}

async function verifyTypedAgentBatch(
  ops: Operations,
  host: ReturnType<typeof prodKernel>["host"],
  workspace: string,
  sourceId: string,
) {
  const evidence = await sourceEvidence(ops, sourceId);
  const ownerId = await seedEvidenceWorkspace(ops, workspace);
  const client = ops.forClient?.({
    grantId: "mcp-typed",
    via: "mcp",
    principalId: host.current().principal.id,
    workspaceId: workspace,
    revision: host.current().revision,
    actions: ["read", "create", "update"],
    types: ["*"],
    live: () => true,
  });
  assert.ok(client);
  const writes = await buildTypedAgentBatchWrites(sourceId, evidence, ownerId);
  const applied = await applyEvidence.call(client, { writes: [...writes] });
  assert.equal(applied.outcome, "committed", JSON.stringify(applied));
  const roleProofId = batchEntities.parse(applied.entities)["role-proof"]?.id;
  assert.ok(roleProofId);
  await verifyOwnerApprovesAgentStatement(ops, roleProofId);
}

async function verifyOwnerApprovesAgentStatement(ops: Operations, roleProofId: string) {
  const before = await statementReview.call(ops, { id: roleProofId });
  assert.equal(before.entity.acceptance, "proposed");
  assert.equal(before.entity.authorKind, "agent");
  assert.equal(before.entity.ownerApproved, false);
  const cardId = before.incoming.find((e) => e.relationType === "has-statement")?.fromId;
  assert.ok(typeof cardId === "string" && cardId, "expected incoming has-statement card");
  const expectedApproval = await readApprovalPair(ops, roleProofId, cardId);
  const reviewed = await statementUpdate.call(ops, {
    requestId: "owner-approve-agent",
    id: roleProofId,
    expectedVersion: before.entity.version,
    expectedApproval,
    patch: { acceptance: "accepted" },
  });
  assert.equal(reviewed.outcome, "committed", JSON.stringify(reviewed));
  const after = await statementReview.call(ops, { id: roleProofId });
  assert.equal(after.entity.acceptance, "accepted");
  assert.equal(after.entity.authorKind, "agent");
  assert.equal(after.entity.ownerApproved, true);
  assert.ok(after.entity.ownerApprovalBinding);
}

async function runTypedAgentBatchTest() {
  const workspace = crypto.randomUUID();
  const permissions = [
    "workspace.owner",
    "workspace.write",
    "graph.apply",
    "role.read",
    "role.write",
    "use-case.read",
    "use-case.write",
  ];
  const { k, host } = prodKernel(workspace, () => "", false, permissions);
  await k.start();
  try {
    const sourceId = await seedDoc(k);
    await k.use(operations, (ops) => verifyTypedAgentBatch(ops, host, workspace, sourceId));
  } finally {
    await k.stop();
  }
}

void test(
  "typed agent batch publishes active role and use-case without legacy evidence bypass and human can approve proposed",
  { timeout: 20000 },
  () => withRoot(runTypedAgentBatchTest),
);
