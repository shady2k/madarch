import assert from "node:assert/strict";
import { test } from "node:test";
import { operations } from "../packages/contracts/operations/src/index.ts";
import { makeK, makeMdFixture } from "./fill-agent-fixture.ts";

async function assertDefaultAndLanguageFill(
  ops: { invoke(n: string, i: unknown, s?: AbortSignal): Promise<unknown> },
  dir: string,
  getCalls: () => number,
  getInst: () => string,
  ac: AbortController,
) {
  const def = (await ops.invoke("fill.run", { source: { kind: "git-repo", path: dir } })) as {
    value: { status: string; producers: { producerId: string }[] };
  };
  assert.equal(def.value.status, "completed");
  assert.equal(getCalls(), 0);
  assert.ok(def.value.producers.every((p) => p.producerId !== "agent"));
  const ag = (await ops.invoke("fill.run", {
    source: { kind: "git-repo", path: dir },
    producers: ["agent"],
    contentLanguage: "ru",
    budget: { maxTurns: 2, maxTokens: 20 },
  })) as { value: { status: string; problems: { message: string }[] } };
  assert.equal(ag.value.status, "partial");
  assert.ok(ag.value.problems.some((p) => p.message.includes("Invalid agent turn")));
  const inst = getInst();
  assert.ok(
    !inst.includes("Use the language of its sources") && inst.includes('"ru"') && inst.includes("strictly verbatim"),
  );
  const cancelled = (await ops.invoke(
    "fill.run",
    { source: { kind: "git-repo", path: dir }, producers: ["agent"], budget: { maxTurns: 2, maxTokens: 50 } },
    ac.signal,
  )) as { outcome: string; value?: { status: string; nodesWritten: number } };
  assert.equal(cancelled.outcome, "rolled_back");
  assert.equal(cancelled.value?.nodesWritten ?? 0, 0);
}

void test("default fill.run spends 0 AI tokens, enforces contentLanguage, and skips late writes on cancel", async () => {
  const fx = makeMdFixture();
  let [aiCalls, instructions] = [0, ""];
  const ac = new AbortController();
  const k = makeK(({ open }) => {
    aiCalls++;
    instructions = open.instructions;
    if (aiCalls === 2) ac.abort(new Error("user cancelled"));
    const text = aiCalls === 1 ? "not-valid-json" : '{"status":"complete","proposals":[]}';
    return Promise.resolve({ output: { kind: "text", text }, usage: { kind: "reported", totalTokens: 15 } });
  });
  await k.start();
  try {
    await k.use(operations, (ops) =>
      assertDefaultAndLanguageFill(
        ops,
        fx.dir,
        () => aiCalls,
        () => instructions,
        ac,
      ),
    );
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
