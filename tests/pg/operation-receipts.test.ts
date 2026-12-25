import assert from "node:assert/strict";
import { test } from "node:test";
import { operations, type Operations } from "../../packages/contracts/operations/src/index.ts";
import { seedDoc, withRoot } from "../ai-acp-accept-fx.ts";
import { authFor, invokeSc, prodKernel, SECRET, setTrigger } from "./operation-receipts-fx.ts";

async function runAllowedAndDenied(ws: string, setDoc: (d: string) => void, docRef: () => string) {
  const { k, host } = prodKernel(ws, docRef);
  await k.start();
  try {
    setDoc(await seedDoc(k));
    const fill = (await invokeSc(k, host, authFor(ws, "pg-run-fill"), "fill.run", {
      source: { kind: "git-repo", revision: "HEAD" },
      producers: ["agent"],
    })) as { outcome: string; value: { nodesWritten: number } };
    assert.deepEqual([fill.outcome, fill.value.nodesWritten], ["committed", 1]);
    const up = (await invokeSc(k, host, authFor(ws, "pg-run-secret"), "service.upsert", {
      name: "PgSvc",
      purpose: `cfg ${SECRET}`,
      requestId: "rs1",
    })) as { outcome: string };
    assert.equal(up.outcome, "committed");
    const denies = [
      authFor(ws, "deny-w", { writeOperations: ["fill.run"] }),
      authFor(ws, "deny-exp", { expiresAt: "2020-01-01T00:00:00Z" }),
      authFor(ws, "deny-r", { automationId: "wrong" }),
      authFor(ws, "deny-star", { allowedOperations: ["*"] }),
    ];
    for (const bad of denies)
      await assert.rejects(() => invokeSc(k, host, bad, "service.upsert", { name: "Denied", requestId: bad.runId }));
  } finally {
    await k.stop();
  }
}

async function verifyPersisted(ws: string, docRef: () => string) {
  const { k } = prodKernel(ws, docRef);
  await k.start();
  try {
    const ev = (await k.use(operations, (o: Operations) =>
      o.invoke("events.list", { topic: "operation.receipt" }),
    )) as {
      items: Array<{ audit?: { actor: { id: string } }; payload: Record<string, unknown> }>;
    };
    const svcRec = ev.items.find((i) => i.payload.runId === "pg-run-secret");
    assert.ok(
      svcRec &&
        ev.items.some((i) => i.payload.runId === "pg-run-fill" && i.payload.operation === "service.upsert-batch"),
    );
    assert.deepEqual(
      [svcRec.audit?.actor.id, svcRec.payload.operation, svcRec.payload.outcome, svcRec.payload.automationId],
      ["pg-rule-1", "service.upsert", "committed", "pg-rule-1"],
    );
    assert.match(String(svcRec.payload.resultDigest), /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(ev.items), new RegExp(SECRET));
    assert.equal(
      ev.items.some((i) => i.payload.runId === "deny-w" && i.payload.outcome === "denied"),
      true,
    );
  } finally {
    await k.stop();
  }
}

async function verifyAppendFailure(ws: string) {
  const logs: { message: string; fields: Readonly<Record<string, unknown>> }[] = [];
  const { k, host } = prodKernel(ws, () => "");
  k.observability.logs.subscribe((e) => void logs.push(e));
  await k.start();
  try {
    const res = (await invokeSc(k, host, authFor(ws, "run-append-fail"), "service.upsert", {
      name: "KeepMe",
      purpose: SECRET,
      requestId: "rf1",
    })) as { outcome: string };
    assert.equal(res.outcome, "committed");
    const found = (await k.use(operations, (o) =>
      o.invoke("graph.search", { type: "service", fields: { name: "KeepMe" } }),
    )) as {
      items: unknown[];
    };
    const ev = (await k.use(operations, (o) => o.invoke("events.list", { topic: "operation.receipt" }))) as {
      items: unknown[];
    };
    assert.equal(found.items.length, 1);
    assert.equal(
      ev.items.some((item) => JSON.stringify(item).includes("run-append-fail")),
      false,
    );
    const errLog = logs.find((l) => l.message === "operation.receipt append failed");
    assert.deepEqual(
      [errLog?.fields.operation, errLog?.fields.outcome, errLog?.fields.reason],
      ["service.upsert", "committed", "append_failed"],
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
