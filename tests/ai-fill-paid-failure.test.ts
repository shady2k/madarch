import assert from "node:assert/strict";
import { test } from "node:test";
import { aiStore, type AiStore } from "../packages/contracts/ai/src/index.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { makeKWithHost, makeMdFixture } from "./fill-agent-fixture.ts";

type Report = { value: { nodesWritten: number; status: string; problems: unknown[] } };
const continueWithoutProposals = JSON.stringify({ status: "continue", proposals: [] });
const marker = "sensitive-driver-detail-4866";
const rejectSecondSettlement = (plugin: Plugin): Plugin => ({
  ...plugin,
  setup: (ctx) =>
    plugin.setup({
      ...ctx,
      provide(token, val) {
        if (token !== aiStore) return ctx.provide(token, val);
        const store = val as AiStore;
        let count = 0;
        const wrapped: AiStore = {
          ...store,
          settle: (input, signal) => (++count === 2 ? Promise.reject(new Error(marker)) : store.settle(input, signal)),
        };
        return ctx.provide(token, wrapped as typeof val);
      },
    }),
});
const text = (t: string, totalTokens: number) => ({
  output: { kind: "text" as const, text: t },
  usage: { kind: "reported" as const, totalTokens },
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
async function documentId(ops: Operations, source: object) {
  await ops.invoke("fill.run", { source });
  const { items } = (await ops.invoke("graph.search", { type: "document" })) as { items: { id: string }[] };
  assert.ok(items[0]);
  return items[0].id;
}
for (const mode of ["unknown", "overspend", "settle", "driver"] as const) {
  void test(`paid fill handles earlier validated proposals after ${mode}`, async () => {
    const fx = makeMdFixture();
    let calls = 0;
    let doc = "";
    const { kernel } = makeKWithHost(
      ({ input, maxTotalTokens }) => {
        assert.equal(input.kind, "text");
        if (++calls === 1) return Promise.resolve(text(firstProposal(input.text, doc), 5));
        assert.match(input.text, /"accepted":1/);
        if (mode === "driver") return Promise.reject(new Error(marker));
        if (mode === "unknown") return Promise.resolve({ ...text("", 0), usage: { kind: "unknown" } });
        if (mode === "overspend") return Promise.resolve(text(continueWithoutProposals, maxTotalTokens + 1));
        return Promise.resolve(text("", 5));
      },
      mode === "settle" ? { wrapStore: rejectSecondSettlement } : undefined,
    );
    await kernel.start();
    try {
      await kernel.use(operations, async (ops) => {
        const source = { kind: "git-repo", path: fx.dir };
        doc = await documentId(ops, source);
        const rep = (await ops.invoke("fill.run", {
          source,
          producers: ["agent"],
          budget: { maxTokens: 40 },
        })) as Report;
        const soft = mode === "overspend";
        assert.deepEqual(
          [calls, rep.value.nodesWritten, rep.value.status],
          soft ? [2, 1, "partial"] : [2, 0, "failed"],
        );
        if (soft) assert.match(JSON.stringify(rep.value.problems), /token budget/i);
        assert.doesNotMatch(JSON.stringify([rep, await ops.invoke("fill.status", {})]), new RegExp(marker));
        assert.equal(((await ops.invoke("service.list", {})) as { items: unknown[] }).items.length, soft ? 1 : 0);
      });
    } finally {
      await kernel.stop();
      fx.cleanup();
    }
  });
}
