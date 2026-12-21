import assert from "node:assert/strict";
import type { AiUsageSample } from "../packages/contracts/ai/src/index.ts";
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
import { wrapScopedOps } from "./fill-agent-harness.ts";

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

const wrapServiceAfterCommit = (
  plugin: Plugin,
  afterCommit: (sig: AbortSignal) => Promise<void>,
  mode?: ReceiptCase,
): Plugin => ({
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
                  return mode === "unknown" ? { outcome: "unknown", value: { unchanged: false } } : res;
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
  const repeat = (await ops.invoke("fill.run", {
    source: { kind: "git-repo", path: dir },
    producers: ["agent"],
    budget: { timeoutMs: 300 },
  })) as FillRes;
  assert.equal(repeat.value?.nodesWritten, 0);
  assert.equal(repeat.outcome, "rolled_back");
  assert.doesNotMatch(JSON.stringify(repeat), /private close detail/);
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

const lastWriteMock =
  (getDoc: () => string) =>
  async ({ open, observer }: Parameters<Parameters<typeof makeKWithHost>[0]>[0]) => {
    const text = buildServiceProposal(String(open.context.initialMessage), getDoc());
    const s1: AiUsageSample = { scope: "run", sequence: 1, source: "mock", mode: "delta", totalTokens: 15 };
    await observer.onEvent({
      runId: open.runId,
      sequence: 1,
      kind: "message",
      timestamp: new Date().toISOString(),
      text,
    });
    await observer.onEvent({
      runId: open.runId,
      sequence: 2,
      kind: "usage",
      timestamp: new Date().toISOString(),
      usage: s1,
    });
    return {
      runId: open.runId,
      outcome: "completed" as const,
      usage: { status: "complete" as const, totalTokens: 15, samples: [s1] },
      finalSequence: 2,
    };
  };
void test("AI deadline expiring after last confirmed upsert preserves write count and reports partial", async () => {
  const fx = makeMdFixture();
  let docId = "";
  let held = false;
  const { kernel, host } = makeKWithHost(
    lastWriteMock(() => docId),
    {
      close: () => Promise.reject(new Error("private close detail")),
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
      runLastWriteBoundary(wrapScopedOps(kernel, host, ops), fx.dir, (id) => {
        docId = id;
      }),
    );
    assert.equal(held, true);
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});

type ReceiptCase = "caller" | "repeat" | "permissions" | "workspace" | "provider" | "generation" | "unknown";
const receiptFixture = (mode: ReceiptCase, enabled: () => boolean, barrier: () => Promise<void>) =>
  makeKWithHost(() => Promise.reject(new Error("unexpected model call")), {
    providerAvailability: (owner) => owner !== "service" || enabled(),
    wrapService: (p) => wrapServiceAfterCommit(p, barrier, mode),
  });
const expectedFor = (mode: ReceiptCase) =>
  mode === "caller" || mode === "repeat"
    ? { outcome: "committed", unchanged: mode === "repeat" }
    : { outcome: mode === "unknown" ? "unknown" : "committed" };
for (const mode of ["caller", "repeat", "permissions", "workspace", "provider", "generation", "unknown"] as const) {
  void test(`operation owner receipt after handler: ${mode}`, async () => {
    const ac = new AbortController();
    const held = Promise.withResolvers<undefined>();
    const arrived = Promise.withResolvers<undefined>();
    let enabled = true;
    let armed = false;
    const { kernel, host } = receiptFixture(
      mode,
      () => enabled,
      async () => {
        if (!armed) return;
        arrived.resolve(undefined);
        await held.promise;
      },
    );
    await kernel.start();
    try {
      const { pending } = await kernel.use(operations, async (ops) => {
        const write = (req: string, signal?: AbortSignal) =>
          ops.invoke("service.upsert", { name: "Receipt service", requestId: req }, signal);
        if (mode === "repeat") await write("initial");
        armed = true;
        return { pending: write("second", ac.signal) };
      });
      await arrived.promise;
      if (mode === "permissions") host.update({ permissions: [] });
      if (mode === "workspace") host.update({ workspaceId: "other" });
      if (mode === "provider") enabled = false;
      if (mode === "generation") await kernel.stop();
      ac.abort();
      held.resolve(undefined);
      assert.deepEqual(await pending, expectedFor(mode));
    } finally {
      held.resolve(undefined);
      await kernel.stop();
    }
  });
}
