import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import { fixtureFillRun as fill } from "../test-support/fill-test-operations.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { aiStore, type AiStore, type AiUsageSample } from "../packages/contracts/ai/src/index.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { makeKWithHost, makeMdFixture } from "./fill-agent-fixture.ts";
import { wrapScopedOps } from "./fill-agent-harness.ts";

const marker = "sensitive-driver-detail-4866";
const rejectSettlement = (plugin: Plugin): Plugin => ({
  ...plugin,
  setup: (ctx) =>
    plugin.setup({
      ...ctx,
      provide(token, val) {
        if (token !== aiStore) return ctx.provide(token, val);
        const store = val as AiStore;
        const wrapped: AiStore = { ...store, settle: () => Promise.reject(new Error(marker)) };
        return ctx.provide(token, wrapped as typeof val);
      },
    }),
});
function firstProposal(input: string, id: string) {
  const { inventory } = JSON.parse(input) as { inventory: { kinds: { kind: string; schema: { prefix: string } }[] } };
  const k = inventory.kinds.find(({ schema }) => schema.prefix === "service");
  assert.ok(k);
  return JSON.stringify({
    status: "continue",
    proposals: [
      {
        fact: { intent: "entity", ref: "svc", entityKind: k.kind, fields: { name: "New service" } },
        citation: { id, lineStart: 1, lineEnd: 1 },
      },
    ],
  });
}
async function documentId(ops: Operations, source: GraphRow) {
  await fill.dispatch.call(ops, { source });
  const { items } = await graphOperation.search.call(ops, { type: "document" });
  const id = items[0]?.id;
  assert.ok(typeof id === "string" && id);
  return id;
}
const paidMock =
  (mode: "unknown" | "overspend" | "settle" | "driver", getDoc: () => string) =>
  async ({ open, observer }: Parameters<Parameters<typeof makeKWithHost>[0]>[0]) => {
    const text = firstProposal(String(open.context.initialMessage), getDoc());
    await observer.onEvent({
      runId: open.runId,
      sequence: 1,
      kind: "message",
      timestamp: new Date().toISOString(),
      text,
    });
    if (mode === "driver") throw new Error(marker);
    if (mode === "unknown")
      return {
        runId: open.runId,
        outcome: "completed" as const,
        usage: { status: "unknown" as const, totalTokens: null },
        finalSequence: 1,
      };
    const s1: AiUsageSample = {
      scope: "run",
      sequence: 1,
      source: "mock",
      mode: "delta",
      totalTokens: mode === "overspend" ? 45 : 5,
    };
    await observer.onEvent({
      runId: open.runId,
      sequence: 2,
      kind: "usage",
      timestamp: new Date().toISOString(),
      usage: s1,
    });
    return {
      runId: open.runId,
      outcome: mode === "overspend" ? ("cancelled" as const) : ("completed" as const),
      ...(mode === "overspend" ? { reason: "token_budget_exceeded" } : {}),
      usage: { status: "complete" as const, totalTokens: s1.totalTokens, samples: [s1] },
      finalSequence: 2,
    };
  };
for (const mode of ["unknown", "overspend", "settle", "driver"] as const) {
  void test(`paid fill handles earlier validated proposals after ${mode}`, async () => {
    const fx = makeMdFixture();
    let doc = "";
    const { kernel, host } = makeKWithHost(
      paidMock(mode, () => doc),
      mode === "settle" ? { wrapStore: rejectSettlement } : undefined,
    );
    await kernel.start();
    try {
      await kernel.use(operations, async (base) => {
        const ops = wrapScopedOps(kernel, host, base);
        const source = { kind: "git-repo", path: fx.dir };
        doc = await documentId(ops, source);
        const rep = await fill.diagnostics.call(ops, {
          source,
          producers: ["agent"],
          budget: { maxTokens: 40 },
        });
        const soft = mode === "overspend";
        assert.deepEqual([rep.value.nodesWritten, rep.value.status], soft ? [1, "partial"] : [0, "failed"]);
        if (soft) assert.match(JSON.stringify(rep.value.problems), /token budget/i);
        assert.doesNotMatch(JSON.stringify([rep, await fill.status.call(ops, {})]), new RegExp(marker));
        assert.equal((await fill.services.call(ops, {})).items.length, soft ? 1 : 0);
      });
    } finally {
      await kernel.stop();
      fx.cleanup();
    }
  });
}
