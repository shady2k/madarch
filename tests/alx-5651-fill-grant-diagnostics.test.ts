import assert from "node:assert/strict";
import { test } from "node:test";
import { AiError, type Ai, type AiRunObserver } from "../packages/contracts/ai/src/index.ts";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import {
  operations,
  scopedOperations,
  type OperationContext,
  type Operations,
  type RuleAuthority,
  type RunPrincipal,
} from "../packages/contracts/operations/src/index.ts";
import { progressiveReadToolSchemas } from "../plugins/data/graph-operations/src/index.ts";
import { createToolGateway, validatePrincipal } from "../plugins/platform/ai/src/grant.ts";
import { buildFillProvider } from "../plugins/platform/fill/src/operations.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";
import { AGENT_PREFIXES, makeKWithHost, makeMdFixture, type MockRunFn } from "./fill-agent-fixture.ts";

const futureIso = () => new Date(Date.now() + 60_000).toISOString();
const makeAiHost = () => ({
  current: () => ({
    principal: { id: "alice" },
    workspaceId: "ws-1",
    revision: "1",
    permissions: ["ai.use"],
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
});

const assertForbidden = async (fn: () => Promise<unknown>, expected: string) => {
  await assert.rejects(fn, (err: unknown) => {
    assert.ok(err instanceof AiError && err.code === "forbidden");
    assert.equal(err.message, expected);
    return true;
  });
};

void test("validatePrincipal names mismatched fields without leaking identifier values", () => {
  const snap = {
    signal: new AbortController().signal,
    workspaceId: "ws-secret-expected",
    principalId: "principal-secret-expected",
    revision: "1",
  };
  const principal: RunPrincipal = {
    runId: "run-actual",
    automationId: " ",
    workspaceId: "ws-secret-actual",
    principalId: "principal-secret-actual",
    expiresAt: futureIso(),
    allowedOperations: [],
    writeOperations: [],
  };
  assert.throws(
    () =>
      validatePrincipal(
        { runId: "run-expected", automationId: "auto-1", goal: "g", context: {}, tools: [], principal },
        snap,
      ),
    (err: unknown) => {
      assert.ok(err instanceof AiError && err.code === "forbidden");
      assert.equal(err.message, "RunPrincipal mismatch (automationId, workspaceId, principalId, runId)");
      assert.ok(!err.message.includes("secret") && !err.message.includes("run-actual"));
      return true;
    },
  );
});

void test("createToolGateway reports exact forbidden reason and registered tool name", async () => {
  const host = makeAiHost();
  const snap = { signal: new AbortController().signal, workspaceId: "ws-1", principalId: "alice", revision: "1" };
  const pr: RunPrincipal = {
    runId: "run-1",
    automationId: "auto-1",
    workspaceId: "ws-1",
    principalId: "alice",
    expiresAt: futureIso(),
    allowedOperations: ["graph.search", "service.upsert"],
    writeOperations: [],
  };
  const tools = [
    { name: "graph.search", description: "s", mode: "read" as const },
    { name: "graph.neighbors", description: "n", mode: "read" as const },
    { name: "service.upsert", description: "u", mode: "write" as const },
  ];
  const gw = createToolGateway(host, snap, pr, tools, () => Promise.resolve({ ok: true }));
  const gwNoExec = createToolGateway(host, snap, pr, tools, undefined);
  const sig = new AbortController().signal;
  await assertForbidden(() => gw.call("evil.arbitrary-secret-tool", {}, sig), "Tool not registered in grant (unknown)");
  await assertForbidden(() => gw.call("graph.neighbors", {}, sig), "Tool not permitted (graph.neighbors)");
  await assertForbidden(() => gw.call("service.upsert", {}, sig), "Operation mode denied (service.upsert: mode=write)");
  await assertForbidden(() => gwNoExec.call("graph.search", {}, sig), "Tool executor unavailable (graph.search)");
});

const failingProducer: FillProducer = {
  id: "agent",
  name: "Agent",
  requiresAi: true,
  coverage: "gaps",
  produces: "*",
  run: (_input, ctx) =>
    ctx.runAgentSession
      ? ctx.runAgentSession(() =>
          Promise.resolve({
            task: { instructions: "g", initialMessage: "{}" },
            handlers: { onText: () => Promise.resolve(undefined), onStop: () => undefined },
            finish: () => ({ producerId: "agent", commitSha: "", intents: [], skippedKinds: [], problems: [] }),
          }),
        )
      : Promise.reject(new Error("missing runAgentSession")),
};

const runFillWithAiError = async (err: AiError) => {
  const ai: Ai = { open: () => Promise.reject(err) };
  const ops: Operations = {
    list: () => ["graph.search"],
    describe: (name) => (name === "graph.search" ? { name, owner: "g", description: "s" } : undefined),
    invoke: () => Promise.resolve({ items: [] }),
  };
  const svc = createFillService({
    ops,
    producers: [failingProducer],
    lifecycle: new AbortController().signal,
    now: () => new Date().toISOString(),
    ai,
    readTools: [{ name: "graph.search", description: "s", mode: "read" }],
  });
  const runOp = buildFillProvider(svc).operations.find((o) => o.name === "fill.run");
  assert.ok(runOp);
  const runPrincipal: RunPrincipal = {
    runId: "r-diag",
    workspaceId: "ws-1",
    automationId: "rule-1",
    principalId: "alice",
    expiresAt: futureIso(),
    allowedOperations: ["fill.run", "graph.search"],
    writeOperations: ["fill.run"],
  };
  const ctx: OperationContext = {
    principal: { id: "alice" },
    workspaceId: "ws-1",
    revision: "1",
    opaque: {},
    signal: new AbortController().signal,
    runPrincipal,
    scopedInvoke: (n, inp, sg) => ops.invoke(n, inp, sg),
  };
  const out = (await runOp.handler({ source: { kind: "git-repo", path: "." }, producers: ["agent"] }, ctx)) as {
    value: { status: string; problems: { message: string }[] };
  };
  return out.value;
};

void test("fill.run preserves specific AiError(forbidden) message and falls back when empty", async () => {
  const specific = await runFillWithAiError(new AiError("forbidden", "Tool not permitted (graph.neighbors)"));
  assert.equal(specific.status, "failed");
  assert.equal(specific.problems[0]?.message, "AI forbidden: Tool not permitted (graph.neighbors)");

  const fallback = await runFillWithAiError(new AiError("forbidden", "   "));
  assert.equal(fallback.status, "failed");
  assert.equal(fallback.problems[0]?.message, "AI or required graph read permission unavailable (ai.use / graph.read)");
});

const emitComplete = async (observer: AiRunObserver, runId: string) => {
  const sample = { scope: "run" as const, sequence: 1, source: "mock", mode: "delta" as const, totalTokens: 1 };
  const ts = new Date().toISOString();
  await observer.onEvent({ runId, sequence: 1, kind: "usage", timestamp: ts, usage: sample });
  await observer.onEvent({
    runId,
    sequence: 2,
    kind: "message",
    timestamp: ts,
    text: JSON.stringify({ status: "complete", proposals: [] }),
  });
  return {
    runId,
    outcome: "completed" as const,
    usage: { status: "complete" as const, totalTokens: 1, samples: [sample] },
    finalSequence: 2,
  };
};

const makeFillAuthority = (workspaceId: string, principalId: string, reads: readonly string[]): RuleAuthority => {
  const writes = AGENT_PREFIXES.flatMap((p) => [
    `${p}.upsert`,
    `${p}.upsert-batch`,
    `${p}.relation.link`,
    `${p}.relation.link-batch`,
  ]);
  const runPrincipal: RunPrincipal = {
    runId: "fill-grant-1",
    workspaceId,
    principalId,
    automationId: "auto-fill-1",
    expiresAt: futureIso(),
    allowedOperations: [
      "fill.run",
      "graph.read",
      ...reads,
      "graph.apply",
      ...AGENT_PREFIXES.flatMap((p) => [`${p}.schema`, `${p}.resolve`]),
      ...writes,
    ],
    writeOperations: ["fill.run", "graph.apply", ...writes],
  };
  return { ruleId: runPrincipal.automationId, workspaceId, principalId, runId: runPrincipal.runId, runPrincipal };
};

const runFillCheck = async (mock: MockRunFn, expectedReads: readonly string[]) => {
  const fx = makeMdFixture();
  const { kernel, host } = makeKWithHost(mock);
  await kernel.start();
  try {
    const access = host.current();
    const authority = makeFillAuthority(access.workspaceId, access.principal.id, expectedReads);
    await kernel.use(operations, async () => {
      const input = { source: { kind: "git-repo", path: fx.dir }, producers: ["agent"], kinds: ["service"] };
      const report = (await kernel.use(scopedOperations, (sc) =>
        sc.invoke(authority, access.permissions, "fill.run", input, new AbortController().signal, () => undefined),
      )) as { value: { status: string; problems: { message: string }[] } };
      assert.equal(report.value.status, "completed", JSON.stringify(report.value.problems));
    });
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
};

void test("fill.agent exposes all 6 public read tools via grant, hides graph.read, and rejects writes", async () => {
  const expectedReads = progressiveReadToolSchemas()
    .map((t) => t.name)
    .sort();
  assert.equal(expectedReads.length, 6);
  const state = { neighborsOk: false, batchGetOk: false };
  const mock: MockRunFn = async ({ open, observer, signal }) => {
    const grant = open.mcpGrant;
    assert.ok(grant);
    const seen = grant.tools.map((t) => t.name).sort();
    assert.deepEqual(seen, expectedReads);
    assert.ok(!seen.includes("graph.read"));
    state.neighborsOk = typeof (await grant.call("graph.neighbors", { id: "missing" }, signal)).output === "object";
    state.batchGetOk = typeof (await grant.call("graph.batch_get", { ids: ["missing"] }, signal)).output === "object";
    await assertForbidden(() => grant.call("service.upsert", {}, signal), "Tool not registered in grant (unknown)");
    return emitComplete(observer, open.runId);
  };
  await runFillCheck(mock, expectedReads);
  assert.deepEqual(state, { neighborsOk: true, batchGetOk: true });
});
