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
  assert.deepEqual(await client.invoke(unsupported.operation, unsupported.input), { outcome: "rolled_back" });
  assert.deepEqual(await client.invoke("graph.apply-evidence", { writes: [...writes, unsupported] }), {
    outcome: "rolled_back",
    failure: { index: writes.length, operation: unsupported.operation, code: "rolled_back" },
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
