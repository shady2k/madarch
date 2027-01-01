import { z } from "zod";
import { graphRow } from "../../packages/contracts/graph/src/index.ts";
import { eventsListOperation, graphOperationsClient } from "../../packages/contracts/graph/src/operations.ts";
import { defineEntityTestOperation } from "../../test-support/entity-test-operations.ts";
import { fillRun } from "../../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { operations } from "../../packages/contracts/operations/src/index.ts";
import { seedDoc, withRoot } from "../ai-acp-accept-fx.ts";
import { authFor, invokeSc, prodKernel, SECRET, setTrigger } from "./operation-receipts-fx.ts";

const upsertService = defineEntityTestOperation("service.upsert", z.object({ outcome: z.string() }));
const upsertServiceBatch = defineEntityTestOperation("service.upsert-batch", graphRow);
const receipt = graphRow.and(
  z.object({
    audit: z.object({ actor: z.object({ id: z.string() }) }).optional(),
    payload: graphRow,
  }),
);

async function runAllowedAndDenied(ws: string, setDoc: (d: string) => void, docRef: () => string) {
  const { k, host } = prodKernel(ws, docRef);
  await k.start();
  try {
    setDoc(await seedDoc(k));
    const fill = (await invokeSc(k, host, authFor(ws, "pg-run-fill"), fillRun.name, {
      source: { kind: "git-repo", revision: "HEAD" },
      producers: ["agent"],
    })) as { outcome: string; value: { nodesWritten: number } };
    assert.deepEqual([fill.outcome, fill.value.nodesWritten], ["committed", 1]);
    const up = (await invokeSc(k, host, authFor(ws, "pg-run-secret"), upsertService.name, {
      name: "PgSvc",
      purpose: `cfg ${SECRET}`,
      requestId: "rs1",
    })) as { outcome: string };
    assert.equal(up.outcome, "committed");
    const denies = [
      authFor(ws, "deny-w", { writeOperations: [fillRun.name] }),
      authFor(ws, "deny-exp", { expiresAt: "2020-01-01T00:00:00Z" }),
      authFor(ws, "deny-r", { automationId: "wrong" }),
      authFor(ws, "deny-star", { allowedOperations: ["*"] }),
    ];
    for (const bad of denies)
      await assert.rejects(() => invokeSc(k, host, bad, upsertService.name, { name: "Denied", requestId: bad.runId }));
  } finally {
    await k.stop();
  }
}

async function verifyPersisted(ws: string, docRef: () => string) {
  const { k } = prodKernel(ws, docRef);
  await k.start();
  try {
    const ev = await k.use(operations, (ops) => eventsListOperation.call(ops, { topic: "operation.receipt" }));
    const items = receipt.array().parse(ev.items);
    const svcRec = items.find((i) => i.payload.runId === "pg-run-secret");
    assert.ok(
      svcRec && items.some((i) => i.payload.runId === "pg-run-fill" && i.payload.operation === upsertServiceBatch.name),
    );
    assert.deepEqual(
      [svcRec.audit?.actor.id, svcRec.payload.operation, svcRec.payload.outcome, svcRec.payload.automationId],
      ["pg-rule-1", upsertService.name, "committed", "pg-rule-1"],
    );
    const digest = svcRec.payload.resultDigest;
    assert.ok(typeof digest === "string");
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(items), new RegExp(SECRET));
    assert.equal(
      items.some((i) => i.payload.runId === "deny-w" && i.payload.outcome === "denied"),
      true,
    );
  } finally {
    await k.stop();
  }
}

async function verifyAppendFailure(ws: string) {
  const { k, host } = prodKernel(ws, () => "");
  const logs: Parameters<Parameters<typeof k.observability.logs.subscribe>[0]>[0][] = [];
  k.observability.logs.subscribe((e) => void logs.push(e));
  await k.start();
  try {
    const res = (await invokeSc(k, host, authFor(ws, "run-append-fail"), upsertService.name, {
      name: "KeepMe",
      purpose: SECRET,
      requestId: "rf1",
    })) as { outcome: string };
    assert.equal(res.outcome, "committed");
    const found = await k.use(operations, (ops) =>
      graphOperationsClient(ops).search({ type: "service", fields: { name: "KeepMe" } }),
    );
    const ev = await k.use(operations, (ops) => eventsListOperation.call(ops, { topic: "operation.receipt" }));
    assert.equal(found.items.length, 1);
    assert.equal(
      ev.items.some((item) => JSON.stringify(item).includes("run-append-fail")),
      false,
    );
    const errLog = logs.find((l) => l.message === "operation.receipt append failed");
    assert.deepEqual(
      [errLog?.fields.operation, errLog?.fields.outcome, errLog?.fields.reason],
      [upsertService.name, "committed", "append_failed"],
    );
    assert.doesNotMatch(JSON.stringify(logs), new RegExp(SECRET));
  } finally {
    await k.stop();
  }
}

void test("production postgres wiring persists redacted operation receipts across restarts", { timeout: 30000 }, () =>
  withRoot(async () => {
    const ws = `pg_rec_${String(Date.now())}`;
    let doc = "";
    await runAllowedAndDenied(
      ws,
      (d) => (doc = d),
      () => doc,
    );
    await verifyPersisted(ws, () => doc);
  }),
);

void test("production postgres wiring fails closed without receipt adapter and survives append failure without retry", async () => {
  const [ws, fn] = [`pg_rec_fail_${String(Date.now())}`, `deny_receipt_${String(Date.now())}`];
  const missing = prodKernel(ws, () => "", true).k;
  try {
    await missing.start();
    assert.equal(missing.health().ready, false);
    await assert.rejects(() => missing.use(operations, (o) => o.list()));
  } finally {
    await missing.stop();
  }
  await setTrigger(fn);
  try {
    await verifyAppendFailure(ws);
  } finally {
    await setTrigger(fn, true);
  }
});
