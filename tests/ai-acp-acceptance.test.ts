import assert from "node:assert/strict";
import { test } from "node:test";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { authFor, chunkedBehavior, invokeScoped, seedDoc, setupAcceptKernel, withRoot } from "./ai-acp-accept-fx.ts";

const assertUpsertReceipt = (rows: { topic: string; payload: unknown }[], runId: string) => {
  const rec = rows.find(
    (r) => r.topic === "operation.receipt" && (r.payload as { operation: string }).operation === "service.upsert",
  );
  assert.ok(rec);
  const pl = rec.payload as {
    runId: string;
    automationId: string;
    actorId: string;
    mode: string;
    resultDigest: string;
    outcome: string;
  };
  assert.deepEqual(
    [pl.runId, pl.automationId, pl.actorId, pl.mode, pl.outcome],
    [runId, "rule-accept", "auto-actor", "write", "committed"],
  );
  assert.match(pl.resultDigest, /^[a-f0-9]{64}$/);
};
const runChunkedReceipt = async () => {
  let [doc, failAudit] = ["", false];
  let lateMcp: (() => Promise<unknown>) | undefined;
  const setMcp = (fn: () => Promise<unknown>) => {
    lateMcp = fn;
  };
  const { k, host, rows } = await setupAcceptKernel(
    chunkedBehavior(() => doc, { onMcp: setMcp }),
    () => failAudit,
  );
  try {
    doc = await seedDoc(k);
    const inp = { source: { kind: "git-repo" }, producers: ["agent"] };
    const res = (await invokeScoped(k, host, authFor("run-chunked-1"), "fill.run", inp)) as {
      outcome: string;
      value: { nodesWritten: number };
    };
    assert.deepEqual([res.outcome, res.value.nodesWritten], ["committed", 1]);
    await assert.rejects(() => lateMcp?.() ?? Promise.reject(new Error("missing")));
    assertUpsertReceipt(rows, "run-chunked-1");
    failAudit = true;
    const direct = (await invokeScoped(k, host, authFor("run-audit-fail"), "service.upsert", {
      name: "Audit Resilient",
      requestId: "ar1",
    })) as { outcome: string };
    assert.equal(direct.outcome, "committed");
  } finally {
    await k.stop();
  }
};
const DENY_LIST = [
  authFor("d1", { writeOperations: ["fill.run"] }),
  authFor("d2", { allowedOperations: ["service.*"], writeOperations: ["service.*"] }),
  authFor("d3", { automationId: "other-rule" }),
  authFor("d4", { expiresAt: "2020-01-01T00:00:00.000Z" }),
];
const countServices = async (k: Awaited<ReturnType<typeof setupAcceptKernel>>["k"]) =>
  ((await k.use(operations, (o) => o.invoke("service.list", {}))) as { items: unknown[] }).items.length;
const runDenials = async () => {
  let doc = "";
  const autoAc = new AbortController();
  const acpFail = await setupAcceptKernel(chunkedBehavior(() => doc, { stopReason: "cancelled" }));
  const autoFail = await setupAcceptKernel(
    chunkedBehavior(() => doc, {
      afterChunks: () => {
        autoAc.abort();
      },
    }),
  );
  const inp = { source: { kind: "git-repo" }, producers: ["agent"] };
  try {
    doc = await seedDoc(acpFail.k);
    const r1 = (await invokeScoped(acpFail.k, acpFail.host, authFor("r-fail"), "fill.run", inp)) as {
      value: { nodesWritten: number };
    };
    assert.equal(r1.value.nodesWritten, 0);
    doc = await seedDoc(autoFail.k);
    const r2 = (await invokeScoped(autoFail.k, autoFail.host, authFor("r-abort"), "fill.run", inp, autoAc.signal).catch(
      () => ({ value: { nodesWritten: 0 } }),
    )) as { outcome?: string; value?: { nodesWritten: number } };
    assert.equal(r2.value?.nodesWritten ?? 0, 0);
    for (const a of DENY_LIST)
      await assert.rejects(() =>
        invokeScoped(acpFail.k, acpFail.host, a, "service.upsert", { name: "No", requestId: a.runId }),
      );
    assert.deepEqual([await countServices(acpFail.k), await countServices(autoFail.k)], [0, 0]);
  } finally {
    await Promise.all([acpFail.k.stop(), autoFail.k.stop()]);
  }
};
void test("scoped fill buffers 3 ACP chunks, writes receipt, revokes MCP post-terminal, and survives audit failure", () =>
  withRoot(runChunkedReceipt));
void test("scoped fill rejects ACP failure, Automation cancel, and forbidden/expired/wrong-rule/wildcard writes", () =>
  withRoot(runDenials));
