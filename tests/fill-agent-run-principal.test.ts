import type { GraphRow, GraphValue } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ai, AiOpenInput } from "../packages/contracts/ai/src/index.ts";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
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
const agentProducer: FillProducer = {
  id: "agent",
  name: "Agent",
  requiresAi: true,
  coverage: "gaps",
  produces: "*",
  run: (_input, ctx) => {
    if (!ctx.runAgentSession) return Promise.reject(new Error("missing runAgentSession"));
    return ctx.runAgentSession(() =>
      Promise.resolve({
        task: { instructions: "g", initialMessage: "{}" },
        handlers: { onText: () => Promise.resolve(undefined), onStop: () => undefined },
        finish: () => ({ producerId: "agent", commitSha: "", intents: [], skippedKinds: [], problems: [] }),
      }),
    );
  },
};
const fakeOps: Operations = {
  list: () => ["graph.search"],
  describe: (name) => (name === graphOperation.search.name ? { name, owner: "g", description: "s" } : undefined),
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
  const runOp = buildFillProvider(svc).operations.find((o) => o.name === fillRun.name);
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

const kindSchemas: GraphRow = {
  "repository.schema": { keyEdge: undefined },
  "directory.schema": { keyEdge: { relationType: "code.directory-repository", target: "repository", optional: true } },
  "file.schema": {
    keyEdge: { relationType: "code.file-repository", target: "repository" },
    dag: {
      root: false,
      dependencies: [{ relationType: "code.file-repository", targets: ["repository"], requiredForFillOnly: false }],
    },
  },
  "symbol.schema": {
    keyEdge: { relationType: "code.symbol-file", target: "file" },
    dag: {
      root: false,
      dependencies: [{ relationType: "code.symbol-file", targets: ["file"], requiredForFillOnly: false }],
    },
  },
};
const kindOps: Operations = {
  list: () => [
    "graph.search",
    ...Object.keys(kindSchemas),
    "repository.upsert",
    "directory.upsert",
    "file.upsert",
    "symbol.upsert",
  ],
  describe: (name) => {
    if (name === graphOperation.search.name) return { name, owner: "g", description: "s" };
    const [owner, action] = name.split(".");
    if (owner && action === "upsert") return { name, owner, entityKind: `code.${owner}`, description: name };
    return owner && action === "schema" ? { name, owner, description: name } : undefined;
  },
  invoke: (name) => Promise.resolve(kindSchemas[name] ?? { items: [] }),
};
type CapturedKinds = { inputKinds: readonly string[]; allowed: string[]; schemas: string[] };
const makeKindRunOp = (onSession: (c: CapturedKinds) => void) => {
  const producer: FillProducer = {
    ...agentProducer,
    run: (_input, ctx) => {
      if (!ctx.runAgentSession) return Promise.reject(new Error("missing runAgentSession"));
      return ctx.runAgentSession((args) => {
        const inputKinds = (args.input as { readonly kinds?: readonly string[] }).kinds ?? [];
        onSession({
          inputKinds,
          allowed: [...args.allowedKinds].sort(),
          schemas: args.schemas.map(([kind]) => kind).sort(),
        });
        return Promise.resolve({
          task: { instructions: "g", initialMessage: "{}" },
          handlers: { onText: () => Promise.resolve(undefined), onStop: () => undefined },
          finish: () => ({ producerId: "agent", commitSha: "", intents: [], skippedKinds: [], problems: [] }),
        });
      });
    },
  };
  const svc = createFillService({
    ops: kindOps,
    producers: [producer],
    lifecycle: new AbortController().signal,
    now: () => new Date().toISOString(),
    ai: makeAi(() => undefined),
    readTools: [{ name: "graph.search", description: "s", mode: "read" }],
  });
  const runOp = buildFillProvider(svc).operations.find((o) => o.name === fillRun.name);
  assert.ok(runOp);
  return runOp;
};
void test("ALX-5452: agent session receives single effective kinds set with transitive required owners", async () => {
  const captured: CapturedKinds[] = [];
  const runOp = makeKindRunOp((c) => captured.push(c));
  const ctx: OperationContext = {
    principal: { id: "local-test" },
    workspaceId: "ws-1",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    runPrincipal: makeRp(),
    scopedInvoke: (n, inp, sg) => kindOps.invoke(n, inp, sg),
  };
  const out = (await runOp.handler(
    { source: { kind: "git-repo", path: "." }, producers: ["agent"], kinds: ["code.symbol"] },
    ctx,
  )) as { value: { status: string; problems: GraphValue[] } };
  assert.equal(out.value.status, "completed", JSON.stringify(out.value.problems));
  assert.equal(captured.length, 1);
  assert.deepEqual(
    captured.flatMap((c) => c.inputKinds),
    ["code.repository", "code.file", "code.symbol"],
  );
  assert.deepEqual(captured.flatMap((c) => c.allowed).sort(), ["code.file", "code.repository", "code.symbol"]);
  assert.deepEqual(captured.flatMap((c) => c.schemas).sort(), ["code.file", "code.repository", "code.symbol"]);
});
