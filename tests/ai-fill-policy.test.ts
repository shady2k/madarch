import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import type { FillAgentProducer } from "../packages/contracts/fill/src/index.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { fillAgent } from "../plugins/fill/agent/src/index.ts";
import { makeKWithHost, makeMdFixture } from "./fill-agent-fixture.ts";

type Inv = { kinds: { kind: string; schema: { prefix?: string } }[] };
const serviceKindOf = (text: string) => {
  const inv = (JSON.parse(text) as { inventory: Inv }).inventory;
  const kind = inv.kinds.find((k) => k.schema.prefix === "service")?.kind;
  assert.ok(kind);
  return kind;
};

const makeProposal = (entityKind: string, docId: string) =>
  JSON.stringify({
    status: "complete",
    proposals: [
      {
        fact: { intent: "entity", ref: "svc:billing", entityKind, fields: { name: "Биллинг API" } },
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

async function assertDefaultAndLanguage(
  ops: Operations,
  dir: string,
  state: {
    calls: number;
    inst: string;
    tools: readonly { name: string; parameters?: Readonly<Record<string, unknown>> }[];
  },
) {
  await ops.invoke("workspace.create", { name: "Fill Space", id: "g-fill" });
  await ops.invoke("workspace.update-settings", { contentLanguage: "ru-u-nu-latn" });
  await seedAndFindDoc(ops, dir);
  assert.equal(state.calls, 0);
  const ag = (await ops.invoke("fill.run", {
    source: { kind: "git-repo", path: dir },
    producers: ["agent"],
    budget: { maxTurns: 3, maxTokens: 100 },
  })) as {
    value: { status: string; problems: { message: string }[] };
  };
  assert.equal(ag.value.status, "partial");
  assert.ok(ag.value.problems.some((p) => p.message.includes("Invalid agent turn")));
  assert.ok(
    !state.inst.includes("Use the language of its sources") &&
      state.inst.includes('"ru-u-nu-latn"') &&
      !state.inst.includes('in "en"') &&
      state.inst.includes("strictly verbatim"),
  );
  assert.ok(state.inst.includes('"fact"') && state.inst.includes('"citation"') && state.inst.includes('"lineStart"'));
  const textTool = state.tools.find((t) => t.name === "graph.text");
  assert.deepEqual(textTool?.parameters?.required, ["id", "lineStart", "lineEnd"]);
}

void test("default fill spends 0 tokens, reads workspace.update-settings contentLanguage, and passes tool contracts", async () => {
  const fx = makeMdFixture();
  const state = {
    calls: 0,
    inst: "",
    tools: [] as readonly { name: string; parameters?: Readonly<Record<string, unknown>> }[],
  };
  const { kernel } = makeKWithHost(
    ({ open, input }) => {
      state.calls++;
      [state.inst, state.tools] = [open.instructions, open.tools];
      if (state.calls === 1) {
        const show = open.tools.find((t) => t.name === "graph.show");
        const reqKey = (show?.parameters?.required as string[] | undefined)?.[0];
        assert.equal(reqKey, "id");
        return Promise.resolve({
          output: { kind: "toolCall", callId: "c1", name: "graph.show", input: { [reqKey]: "missing-id" } },
          usage: { kind: "reported", totalTokens: 10 },
        });
      }
      assert.equal(input.kind, "toolResult");
      return Promise.resolve({
        output: { kind: "text", text: "not-valid-json" },
        usage: { kind: "reported", totalTokens: 10 },
      });
    },
    { workspaceStateFile: path.join(fx.dir, ".workspaces.json") },
  );
  await kernel.start();
  try {
    await kernel.use(operations, (ops) => assertDefaultAndLanguage(ops, fx.dir, state));
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});

type FillRes = { outcome: string; value?: { nodesWritten: number; problems: { message: string }[] } };
type GuardScenario = "revoke" | "timeout" | "unknown" | "allow";

function assertRolledBack(res: FillRes, citations: number, expectedCitations: number) {
  assert.equal(res.outcome, "rolled_back");
  assert.equal(res.value?.nodesWritten ?? 0, 0);
  assert.equal(citations, expectedCitations);
}

async function assertWriteGuards(
  ops: Operations,
  dir: string,
  host: ReturnType<typeof makeKWithHost>["host"],
  setCtx: (docId: string, sc: GuardScenario) => void,
  getCitations: () => number,
) {
  const docId = await seedAndFindDoc(ops, dir);
  const runAgent = () =>
    ops.invoke("fill.run", { source: { kind: "git-repo", path: dir }, producers: ["agent"] }) as Promise<FillRes>;
  setCtx(docId, "revoke");
  assertRolledBack(await runAgent(), getCitations(), 1);
  host.update({ permissions: [...host.current().permissions, "ai.use"] });
  setCtx(docId, "timeout");
  assertRolledBack(await runAgent(), getCitations(), 2);
  setCtx(docId, "unknown");
  const unk = await runAgent();
  assert.ok(unk.value);
  assert.equal(unk.value.nodesWritten, 0);
  assert.ok(unk.value.problems.some((p) => p.message.includes("usage")));
  assert.equal(((await ops.invoke("service.list", {})) as { items: unknown[] }).items.length, 0);
  setCtx(docId, "allow");
  const ok = await runAgent();
  assert.equal(ok.outcome, "committed");
  assert.equal(ok.value?.nodesWritten, 1);
  assert.equal(((await ops.invoke("service.list", {})) as { items: unknown[] }).items.length, 1);
}

const waitAbort = (sig: AbortSignal): Promise<void> =>
  sig.aborted
    ? Promise.resolve()
    : new Promise((resolve) => {
        sig.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });

function wrapAgentAfterValidate(
  plugin: Plugin,
  afterValidated: (sig: AbortSignal, intents: number) => Promise<void>,
): Plugin {
  return {
    ...plugin,
    setup: (ctx) =>
      plugin.setup({
        ...ctx,
        provide(tok, val) {
          if (tok !== fillAgent) return ctx.provide(tok, val);
          const prod = val as FillAgentProducer;
          const createSession: FillAgentProducer["createSession"] = async (input) => {
            const sess = await prod.createSession(input);
            return {
              ...sess,
              handlers: {
                ...sess.handlers,
                onText: async (text, sig) => {
                  const reply = await sess.handlers.onText(text, sig);
                  await afterValidated(sig, sess.finish().intents.length);
                  return reply;
                },
              },
            };
          };
          return ctx.provide(tok, { ...prod, createSession } as typeof val);
        },
      }),
  };
}

void test("post-citation revoke or timeout stops non-empty proposals before write, while control pass commits", async () => {
  const fx = makeMdFixture();
  let [docId, scenario, validated] = ["", "revoke" as GuardScenario, 0];
  const ref: { host?: ReturnType<typeof makeKWithHost>["host"] } = {};
  const afterValidated = async (sig: AbortSignal, intents: number) => {
    assert.equal(intents, 1);
    validated += 1;
    if (scenario === "revoke" && ref.host)
      ref.host.update({ permissions: ref.host.current().permissions.filter((p) => p !== "ai.use") });
    else if (scenario === "timeout") await waitAbort(sig);
  };
  const { kernel, host } = makeKWithHost(
    ({ input }) => {
      assert.equal(input.kind, "text");
      const usage =
        scenario === "unknown" ? ({ kind: "unknown" } as const) : ({ kind: "reported", totalTokens: 15 } as const);
      return Promise.resolve({ output: { kind: "text", text: makeProposal(serviceKindOf(input.text), docId) }, usage });
    },
    {
      policy: { workspaceId: "g-fill", enabled: true, profileId: "p-mock", driverId: "mock", timeoutMs: 250 },
      wrapAgent: (p) => wrapAgentAfterValidate(p, afterValidated),
    },
  );
  ref.host = host;
  await kernel.start();
  try {
    await kernel.use(operations, (ops) =>
      assertWriteGuards(
        ops,
        fx.dir,
        host,
        (id, sc) => ([docId, scenario] = [id, sc]),
        () => validated,
      ),
    );
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
});
