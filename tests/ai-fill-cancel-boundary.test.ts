import assert from "node:assert/strict";
import { test } from "node:test";
import {
  operations,
  type OperationContext,
  type OperationProvider,
  type Operations,
} from "../packages/contracts/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { entityService } from "../plugins/entity/service/src/index.ts";
import { makeKWithHost, makeMdFixture } from "./fill-agent-fixture.ts";

type Inv = { kinds: { kind: string; schema: { prefix?: string } }[] };
type FillRes = {
  outcome: string;
  value?: {
    status: string;
    nodesWritten: number;
    problems: { message: string }[];
    producers: { status: string; nodes: number }[];
  };
};

const waitAbort = (sig: AbortSignal): Promise<void> =>
  sig.aborted
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        sig.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });

const wrapServiceAfterCommit = (plugin: Plugin, afterCommit: (sig: AbortSignal) => Promise<void>): Plugin => ({
  ...plugin,
  setup: (ctx) =>
    plugin.setup({
      ...ctx,
      provide(tok, val) {
        if (tok !== entityService) return ctx.provide(tok, val);
        const prov = val as OperationProvider;
        const ops = prov.operations.map((op) =>
          op.name !== "service.upsert"
            ? op
            : {
                ...op,
                handler: async (input: unknown, c: OperationContext) => {
                  const res = await op.handler(input, c);
                  await afterCommit(c.signal);
                  return res;
                },
              },
        );
        return ctx.provide(tok, { ...prov, operations: ops } as typeof val);
      },
    }),
});

async function runLastWriteBoundary(ops: Operations, dir: string, setDocId: (id: string) => void): Promise<void> {
  await ops.invoke("fill.run", { source: { kind: "git-repo", path: dir } });
  const search = (await ops.invoke("graph.search", { type: "document" })) as { items: { id: string }[] };
  assert.ok(search.items[0]?.id);
  setDocId(search.items[0].id);
  const res = (await ops.invoke("fill.run", {
    source: { kind: "git-repo", path: dir },
    producers: ["agent"],
    budget: { timeoutMs: 300 },
  })) as FillRes;
  assert.ok(res.value && res.value.producers[0]);
  const p0 = res.value.producers[0];
  assert.deepEqual(
    [res.outcome, res.value.status, res.value.nodesWritten, p0.status, p0.nodes],
    ["committed", "partial", 1, "partial", 1],
  );
  assert.ok(res.value.problems.some((p) => p.message.includes("Cancelled after partial writes")));
  assert.equal(((await ops.invoke("service.list", {})) as { items: unknown[] }).items.length, 1);
}

function buildServiceProposal(promptText: string, docId: string): string {
  const kind = (JSON.parse(promptText) as { inventory: Inv }).inventory.kinds.find(
    (k) => k.schema.prefix === "service",
  )?.kind;
  assert.ok(kind);
  return JSON.stringify({
    status: "complete",
    proposals: [
      {
        fact: { intent: "entity", ref: "svc:billing", entityKind: kind, fields: { name: "Биллинг API" } },
        citation: { id: docId, lineStart: 1, lineEnd: 1 },
      },
    ],
  });
}

void test("AI deadline expiring after last confirmed upsert preserves write count and reports partial", async () => {
  const fx = makeMdFixture();
  let docId = "";
  let held = false;
  const { kernel } = makeKWithHost(
    ({ input }) => {
      assert.equal(input.kind, "text");
      return Promise.resolve({
        output: { kind: "text", text: buildServiceProposal(input.text, docId) },
        usage: { kind: "reported", totalTokens: 15 },
      });
    },
    {
      wrapService: (p) =>
        wrapServiceAfterCommit(p, async (sig) => {
          held = true;
          await waitAbort(sig);
        }),
    },
  );
  await kernel.start();
  try {
    await kernel.use(operations, (ops) =>
      runLastWriteBoundary(ops, fx.dir, (id) => {
        docId = id;
      }),
    );
    assert.equal(held, true);
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});
