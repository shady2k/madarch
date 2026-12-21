import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ai, AiOpenInput } from "../packages/contracts/ai/src/index.ts";
import type { FillAgentProducer } from "../packages/contracts/fill/src/index.ts";
import type { OperationContext, Operations, RunPrincipal } from "../packages/contracts/operations/src/index.ts";
import { buildFillProvider } from "../plugins/platform/fill/src/operations.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";

const makeAi = (capture: (i: AiOpenInput) => void): Ai => ({
  open: (input) => {
    capture(input);
    return Promise.resolve({
      runId: input.runId,
      signal: new AbortController().signal,
      run: () =>
        Promise.resolve({
          runId: input.runId,
          outcome: "completed",
          usage: { status: "complete", totalTokens: 0 },
          finalSequence: 0,
        }),
      cancel: () => Promise.resolve(),
      close: () => Promise.resolve(),
    });
  },
});
const agentProducer: FillAgentProducer = {
  id: "agent",
  name: "Agent",
  mode: "agent",
  coverage: "full",
  produces: [],
  createSession: () =>
    Promise.resolve({
      task: { instructions: "g", initialMessage: "{}" },
      handlers: { onText: () => Promise.resolve(undefined), onStop: () => undefined },
      finish: () => ({ producerId: "agent", commitSha: "", intents: [], skippedKinds: [], problems: [] }),
    }),
};
const fakeOps: Operations = {
  list: () => ["graph.search"],
  describe: (name) => (name === "graph.search" ? { name, owner: "g", description: "s" } : undefined),
  invoke: () => Promise.resolve({ items: [] }),
};
const makeRp = (): RunPrincipal => ({
  runId: "auto-run-42",
  workspaceId: "ws-1",
  automationId: "rule-9",
  principalId: "local-test",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  allowedOperations: ["fill.run", "graph.search"],
  writeOperations: ["fill.run"],
});
const makeRunOp = (capture: (i: AiOpenInput) => void) => {
  const svc = createFillService({
    ops: fakeOps,
    producers: [agentProducer],
    lifecycle: new AbortController().signal,
    now: () => new Date().toISOString(),
    ai: makeAi(capture),
    readTools: [{ name: "graph.search", description: "s", mode: "read" }],
  });
  const runOp = buildFillProvider(svc).operations.find((o) => o.name === "fill.run");
  assert.ok(runOp);
  return runOp;
};
void test("fill.run forwards OperationContext.runPrincipal and scopedInvoke into ai.open()", async () => {
  let seen: AiOpenInput | undefined;
  const rp = makeRp();
  const runOp = makeRunOp((i) => (seen = i));
  const ctx: OperationContext = {
    principal: { id: "local-test" },
    workspaceId: "ws-1",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    runPrincipal: rp,
    scopedInvoke: (n, inp, sg) => fakeOps.invoke(n, inp, sg),
  };
  const out = (await runOp.handler({ source: { kind: "git-repo", path: "." }, producers: ["agent"] }, ctx)) as {
    value: { runId: string };
  };
  assert.equal(out.value.runId, "auto-run-42");
  assert.ok(seen);
  assert.deepEqual([seen.runId, seen.automationId, seen.principal], ["auto-run-42", "rule-9", rp]);
});
void test("fill.run rejects agent producer before ai.open() when scoped binding is missing", async () => {
  let opened = 0;
  const runOp = makeRunOp(() => {
    opened += 1;
  });
  const ctx: OperationContext = {
    principal: { id: "local-test" },
    workspaceId: "ws-1",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
  };
  const out = (await runOp.handler({ source: { kind: "git-repo", path: "." }, producers: ["agent"] }, ctx)) as {
    outcome: string;
    value: { status: string; problems: { message: string }[] };
  };
  assert.equal(opened, 0);
  assert.equal(out.value.status, "failed");
});
