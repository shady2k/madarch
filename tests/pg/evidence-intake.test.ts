import assert from "node:assert/strict";
import { test } from "node:test";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
import { entityId } from "../../packages/entity-runtime/src/index.ts";
import { seedDoc, withRoot } from "../ai-acp-accept-fx.ts";
import { authFor, invokeSc, prodKernel } from "./operation-receipts-fx.ts";

void test("fill.agent persists a verified proposal with its statement on PostgreSQL", { timeout: 20000 }, () =>
  withRoot(async () => {
    const workspace = crypto.randomUUID();
    let sourceId = "";
    const { k, host } = prodKernel(workspace, () => sourceId);
    await k.start();
    try {
      await seedDoc(k);
      sourceId = "missing-source";
      const rejected = (await invokeSc(k, host, authFor(workspace, crypto.randomUUID()), "fill.run", {
        source: { kind: "git-repo", revision: "HEAD" },
        producers: ["agent"],
      })) as { value: { status: string } };
      assert.notEqual(rejected.value.status, "completed");
      await k.use(operations, async (ops) => {
        assert.equal(((await ops.invoke("statement.list", {})) as { total: number }).total, 0);
        assert.equal(((await ops.invoke("service.list", {})) as { total: number }).total, 0);
      });
      sourceId = await seedDoc(k);
      const result = (await invokeSc(k, host, authFor(workspace, crypto.randomUUID()), "fill.run", {
        source: { kind: "git-repo", revision: "HEAD" },
        producers: ["agent"],
      })) as { value: { status: string; problems: unknown[] } };
      assert.equal(result.value.status, "completed", JSON.stringify(result.value.problems));
      await k.use(operations, async (ops) => {
        const nodes = (await ops.invoke("service.list", {})) as { total: number };
        const statements = (await ops.invoke("statement.list", {})) as { total: number };
        assert.equal(nodes.total, 1);
        assert.equal(statements.total, 1);
      });
    } finally {
      await k.stop();
    }
  }),
);

async function sourceEvidence(ops: Operations, sourceId: string) {
  const found = (await ops.invoke("graph.text", { id: sourceId, lineStart: 1, lineEnd: 1 })) as {
    field: string;
    text: string;
    evidence: Record<string, unknown>;
  };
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
async function evidenceWrites(via: string, name: string, sourceId: string, evidence: object) {
  const statementId = await entityId("statement", [name, null]);
  return [
    {
      operation: "statement.upsert",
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
        fromId: statementId,
        toId: sourceId,
        evidence,
      },
    },
    {
      operation: "service.upsert",
      input: { requestId: `${name}-parent`, name, evidence: statementId },
    },
  ];
}
async function assertClientBatch(
  ops: Operations,
  host: ReturnType<typeof prodKernel>["host"],
  workspace: string,
  sourceId: string,
  evidence: object,
  via: string,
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
  const writes = await evidenceWrites(via, name, sourceId, evidence);
  const unsupported = { operation: "service.upsert", input: { requestId: `${name}-bad`, name: "unsupported" } };
  const denied = (await client.invoke(unsupported.operation, unsupported.input)) as {
    outcome: string;
    gaps: { code: string; fix: string }[];
  };
  assert.equal(denied.outcome, "rolled_back");
  assert.ok(denied.gaps[0]);
  assert.equal(denied.gaps[0].code, "unverified_evidence");
  assert.match(denied.gaps[0].fix, /grounded-in/);
  assert.deepEqual(await client.invoke("graph.apply-evidence", { writes: [...writes, unsupported] }), {
    outcome: "rolled_back",
    failure: { index: writes.length, operation: unsupported.operation, code: "rolled_back", gaps: denied.gaps },
  });
  assert.equal(((await ops.invoke("statement.list", {})) as { total: number }).total, via === "cli" ? 0 : 1);
  assert.deepEqual(await client.invoke("graph.apply-evidence", { writes }), { outcome: "committed" });
}

void test("client batches roll back a verified parent when their last fact lacks evidence", { timeout: 20000 }, () =>
  withRoot(async () => {
    const workspace = crypto.randomUUID();
    const { k, host } = prodKernel(workspace, () => "");
    await k.start();
    try {
      const sourceId = await seedDoc(k);
      await k.use(operations, async (ops) => {
        const evidence = await sourceEvidence(ops, sourceId);
        for (const via of ["cli", "mcp"]) await assertClientBatch(ops, host, workspace, sourceId, evidence, via);
      });
    } finally {
      await k.stop();
    }
  }),
);

void test("graph writes validate supplied diagram references even in draft", { timeout: 20000 }, () =>
  withRoot(async () => {
    const { k } = prodKernel(crypto.randomUUID(), () => "", false, ["graph.apply"]);
    await k.start();
    try {
      await k.use(operations, async (ops) => {
        const write = (id: string, status: string, targetRef?: string) =>
          ops.invoke("graph.apply", {
            requestId: id,
            changes: [
              {
                kind: "support",
                value: {
                  id: `node:${id}`,
                  validFrom: new Date().toISOString(),
                  fact: {
                    kind: "node",
                    value: {
                      id,
                      entityType: "use-case",
                      status,
                      participants: JSON.stringify([{ id: "actor", label: "Actor", targetRef }]),
                    },
                  },
                },
              },
            ],
          });
        assert.deepEqual(await write("draft", "draft"), { outcome: "committed" });
        assert.match(JSON.stringify(await write("bad-draft", "draft", "missing")), /invalid_target_ref/);
        assert.match(JSON.stringify(await write("active", "active")), /missing_relation/);
      });
    } finally {
      await k.stop();
    }
  }),
);

function evidenceFixture(ops: Operations) {
        const node = (id: string, entityType: string, fields: Record<string, unknown> = {}) =>
          ({ kind: "node", value: { id, entityType, ...fields } });
        const edge = (fromId: string, relationType: string, toId: string) =>
          ({ kind: "edge", value: { id: `${fromId}:${relationType}:${toId}`, fromId, toId, relationType, active: true } });
        const write = (...facts: (ReturnType<typeof node> | ReturnType<typeof edge>)[]) => ops.invoke("graph.apply", {
          requestId: crypto.randomUUID(),
          changes: facts.map((fact) => ({ kind: "support", value: {
            id: `${fact.kind}:${fact.value.id}`, fact, validFrom: new Date().toISOString(),
          } })),
        });
        const activate = (id: string, step: string) => write(
          node(id, "use-case", { status: "active", steps: JSON.stringify([{ id: step, label: step }]) }),
          edge(id, "primaryActor", "role-1"), edge(id, "doc.use-case-system", "system-1"),
          edge(id, "has-statement", "proof-1"),
        );
  return { node, write, activate };
}
async function verifyVersionedApproval(ops: Operations) {
  const { node, write, activate } = evidenceFixture(ops);
        assert.deepEqual(await write(node("role-1", "role"), node("system-1", "software-system"),
          node("proof-1", "statement", {
            name: "Proof", version: 1, text: "Reviewed text", authorKind: "person", acceptance: "proposed",
            freshness: "fresh", fragmentField: "steps", fragmentStepId: "reviewed",
          })), { outcome: "committed" });
        const review = (expectedVersion: number, patch: Record<string, unknown>) => ops.invoke("statement.update", {
          requestId: crypto.randomUUID(), id: "proof-1", expectedVersion, patch,
        });
        assert.match(JSON.stringify(await review(1, { acceptance: "accepted" })), /committed/);
        assert.match(JSON.stringify(await activate("wrong-step", "other")), /unverified_evidence/);
        assert.deepEqual(await activate("reviewed-step", "reviewed"), { outcome: "committed" });
        assert.match(JSON.stringify(await review(2, { text: "Edited after approval" })), /committed/);
        assert.match(JSON.stringify(await activate("edited-step", "reviewed")), /unverified_evidence/);
        assert.match(JSON.stringify(await review(3, { acceptance: "accepted" })), /committed/);
        assert.deepEqual(await activate("approved-again", "reviewed"), { outcome: "committed" });
}
void test("owner approval applies only to the statement step and its approved version", { timeout: 20000 }, () =>
  withRoot(async () => {
    const { k } = prodKernel(crypto.randomUUID(), () => "", false, ["graph.apply", "workspace.owner"]);
    await k.start();
    try {
      await k.use(operations, verifyVersionedApproval);
    } finally {
      await k.stop();
    }
  }),
);
