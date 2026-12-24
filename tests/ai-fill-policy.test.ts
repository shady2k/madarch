import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import type { AiUsageSample } from "../packages/contracts/ai/src/index.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { fillAgent } from "../plugins/fill/agent/src/index.ts";
import { makeKWithHost, makeMdFixture } from "./fill-agent-fixture.ts";
import { wrapScopedOps } from "./fill-agent-harness.ts";
type Inv = { kinds: { kind: string; schema: { prefix?: string } }[] };
const serviceKindOf = (text: string) => {
  const kind = (JSON.parse(text) as { inventory: Inv }).inventory.kinds.find(
    (k) => k.schema.prefix === "service",
  )?.kind;
  assert.ok(kind);
  return kind;
};
const makeProposal = (entityKind: string, docId: string, name = "Биллинг API") =>
  JSON.stringify({
    status: "complete",
    proposals: [
      {
        fact: { intent: "entity", ref: `svc:${name}`, entityKind, fields: { name } },
        citation: { id: docId, lineStart: 1, lineEnd: 1 },
      },
    ],
  });
async function seedAndFindDoc(ops: Operations, dir: string): Promise<string> {
  const def = (await ops.invoke("fill.run", { source: { kind: "git-repo", path: dir } })) as {
    value: { status: string; producers: { producerId: string }[] };
  };
  assert.equal(def.value.status, "completed");
  assert.ok(def.value.producers.every((p) => p.producerId !== "agent"));
  const search = (await ops.invoke("graph.search", { type: "document" })) as { items: { id: string }[] };
  assert.ok(search.items[0]?.id);
  return search.items[0].id;
}
type LangState = {
  calls: number;
  inst: string;
  tools: readonly { name: string; parameters?: Readonly<Record<string, unknown>> }[];
};

async function assertDefaultAndLanguage(ops: Operations, dir: string, state: LangState) {
  await ops.invoke("workspace.create", { name: "Fill Space", id: "g-fill" });
  await ops.invoke("workspace.update-settings", { contentLanguage: "ru-u-nu-latn" });
  await seedAndFindDoc(ops, dir);
  assert.equal(state.calls, 0);
  const ag = (await ops.invoke("fill.run", {
    source: { kind: "git-repo", path: dir },
    producers: ["agent"],
    budget: { maxTurns: 3, maxTokens: 100 },
  })) as { value: { status: string; problems: { message: string }[] } };
  assert.equal(ag.value.status, "partial");
  assert.ok(ag.value.problems.some((p) => p.message.includes("Invalid agent response")));
  assert.ok(
    !state.inst.includes("Use the language of its sources") &&
      state.inst.includes('"ru-u-nu-latn"') &&
      !state.inst.includes('in "en"') &&
      state.inst.includes("strictly verbatim"),
  );
  assert.ok(state.inst.includes('"fact"') && state.inst.includes('"citation"') && state.inst.includes('"lineStart"'));
  assert.deepEqual(state.tools.find((t) => t.name === "graph.text")?.parameters?.required, ["id"]);
}

const defaultFillMock =
  (state: LangState) =>
  async ({ open, observer, signal }: Parameters<Parameters<typeof makeKWithHost>[0]>[0]) => {
    state.calls++;
    [state.inst, state.tools] = [open.goal, open.tools];
    const reqKey = (open.tools.find((t) => t.name === "graph.show")?.parameters?.required as string[] | undefined)?.[0];
    assert.equal(reqKey, "id");
    await open.mcpGrant?.call("graph.show", { [reqKey]: "missing-id" }, signal).catch(() => undefined);
    const s1: AiUsageSample = { scope: "run", sequence: 1, source: "mock", mode: "delta", totalTokens: 20 };
    await observer.onEvent({
      runId: open.runId,
      sequence: 1,
      kind: "message",
      timestamp: new Date().toISOString(),
      text: "not-valid-json",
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
      usage: { status: "complete" as const, totalTokens: 20, samples: [s1] },
      finalSequence: 2,
    };
  };
void test("default fill spends 0 tokens, reads workspace.update-settings contentLanguage, and passes tool contracts", async () => {
  const fx = makeMdFixture();
  const state: LangState = { calls: 0, inst: "", tools: [] };
  const { kernel, host } = makeKWithHost(defaultFillMock(state), {
    workspaceStateFile: path.join(fx.dir, ".workspaces.json"),
  });
  await kernel.start();
  try {
    await kernel.use(operations, (ops) => assertDefaultAndLanguage(wrapScopedOps(kernel, host, ops), fx.dir, state));
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});

type FillRes = {
  outcome: string;
  value?: {
    status: string;
    nodesWritten: number;
    problems: { message: string }[];
    producers: { status: string; nodes: number }[];
  };
};
type GuardScenario = "revoke" | "timeout" | "unknown" | "allow";
type GuardState = {
  docId: string;
  sc: GuardScenario;
  validated: number;
  ac?: AbortController | undefined;
  host?: ReturnType<typeof makeKWithHost>["host"];
};
const assertRolledBack = (res: FillRes, citations: number, expected: number) => {
  assert.deepEqual([res.outcome, res.value?.nodesWritten ?? 0, citations], ["rolled_back", 0, expected]);
};
async function assertWriteGuards(ops: Operations, dir: string, st: GuardState) {
  const docId = await seedAndFindDoc(ops, dir);
  const runAgent = (sig?: AbortSignal) =>
    ops.invoke("fill.run", { source: { kind: "git-repo", path: dir }, producers: ["agent"] }, sig) as Promise<FillRes>;
  const countServices = async () => ((await ops.invoke("service.list", {})) as { items: unknown[] }).items.length;
  [st.docId, st.sc] = [docId, "revoke"];
  assertRolledBack(await runAgent(), st.validated, 1);
  assert.ok(st.host);
  st.host.update({ permissions: [...st.host.current().permissions, "service.write"] });
  const timeoutAc = new AbortController();
  [st.sc, st.ac] = ["timeout", timeoutAc];
  assertRolledBack(await runAgent(timeoutAc.signal), st.validated, 2);
  [st.sc, st.ac] = ["unknown", undefined];
  const unk = await runAgent();
  assert.ok(unk.value && unk.value.nodesWritten === 0 && unk.value.problems.some((p) => p.message.includes("usage")));
  assert.equal(await countServices(), 0);
  st.sc = "allow";
  const ok = await runAgent();
  assert.ok(ok.value);
  assert.deepEqual([ok.outcome, ok.value.status, ok.value.nodesWritten], ["committed", "completed", 1]);
  assert.equal(await countServices(), 1);
}
const wrapAgent = (plugin: Plugin, after: (sig: AbortSignal, n: number) => void): Plugin => ({
  ...plugin,
  setup: (ctx) =>
    plugin.setup({
      ...ctx,
      provide(tok, val) {
        if (tok !== fillAgent) return ctx.provide(tok, val);
        const prod = val as FillProducer;
        const run: FillProducer["run"] = (input, pctx) => {
          if (!pctx.runAgentSession) return prod.run(input, pctx);
          return prod.run(input, {
            ...pctx,
            runAgentSession: (create) =>
              pctx.runAgentSession!(async (sIn) => {
                const sess = await create(sIn);
                const onText = async (text: string, sig: AbortSignal) => {
                  const reply = await sess.handlers.onText(text, sig);
                  after(sig, sess.finish().intents.length);
                  return reply;
                };
                return { ...sess, handlers: { ...sess.handlers, onText } };
              }),
          });
        };
        return ctx.provide(tok, { ...prod, run } as typeof val);
      },
    }),
});
const guardRunner =
  (st: GuardState) =>
  async ({ open, observer }: Parameters<Parameters<typeof makeKWithHost>[0]>[0]) => {
    const text = makeProposal(serviceKindOf(String(open.context.initialMessage)), st.docId);
    await observer.onEvent({
      runId: open.runId,
      sequence: 1,
      kind: "message",
      timestamp: new Date().toISOString(),
      text,
    });
    if (st.sc === "unknown")
      return {
        runId: open.runId,
        outcome: "completed" as const,
        usage: { status: "unknown" as const, totalTokens: null },
        finalSequence: 1,
      };
    const s1: AiUsageSample = { scope: "run", sequence: 1, source: "mock", mode: "delta", totalTokens: 15 };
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
function makeGuardKernel(st: GuardState) {
  const revokeWrite = () =>
    st.host?.update({ permissions: st.host.current().permissions.filter((p) => p !== "service.write") });
  const afterValidated = (sig: AbortSignal, intents: number) => {
    assert.equal(intents, 1);
    st.validated += 1;
    if (st.sc === "revoke") revokeWrite();
    else if (st.sc === "timeout") {
      st.ac?.abort(new DOMException("Timed out", "TimeoutError"));
      assert.equal(sig.aborted, true);
    }
  };
  return makeKWithHost(guardRunner(st), { wrapAgent: (p) => wrapAgent(p, afterValidated) });
}
void test("post-citation revoke or controlled timeout stops proposals before write, while control pass commits", async () => {
  const [fx, st] = [makeMdFixture(), { docId: "", sc: "revoke" as GuardScenario, validated: 0 } as GuardState];
  const { kernel, host } = makeGuardKernel(st);
  st.host = host;
  await kernel.start();
  try {
    await kernel.use(operations, (ops) => assertWriteGuards(wrapScopedOps(kernel, host, ops), fx.dir, st));
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});
