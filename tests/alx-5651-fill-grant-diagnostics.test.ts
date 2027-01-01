import { z } from "zod";
import { graphValue, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import { graphStorage, type GraphStorage } from "../packages/contracts/graph/src/index.ts";
import { entityId } from "../packages/entity-runtime/src/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { McpOverAcpCaller } from "../plugins/ai/acp/node_modules/@agentclientprotocol/sdk/dist/v1/unstable/acp.js";
import { buildRunAuthority } from "../apps/madarch/src/automation.ts";
import { AiError, type Ai, type AiRunObserver } from "../packages/contracts/ai/src/index.ts";
import type { AutomationRule, AutomationRun } from "../packages/contracts/automation/src/index.ts";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import {
  operations,
  scopedOperations,
  type OperationContext,
  type Operations,
  type RunPrincipal,
} from "../packages/contracts/operations/src/index.ts";
import { progressiveReadToolSchemas } from "../plugins/data/graph-operations/src/index.ts";
import { prepareProposedStatement } from "../plugins/entity/statement/src/intake.ts";
import { createToolGateway, validatePrincipal } from "../plugins/platform/ai/src/grant.ts";
import { buildFillProvider } from "../plugins/platform/fill/src/operations.ts";
import { createFillService } from "../plugins/platform/fill/src/orchestrator.ts";
import { mkPrincipal, withAcp } from "./ai-acp-helpers.ts";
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

const assertForbidden = async <T>(fn: () => Promise<T>, expected: string) => {
  await assert.rejects(fn, (err) => {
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
    (err) => {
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

const stubProducer: FillProducer = {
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

const makeFillOp = (ai: Ai, ops: Operations) => {
  const svc = createFillService({
    ai,
    now: () => "2026-12-28T00:00:00.000Z",
    readTools: [
      { name: "graph.search", description: "s", mode: "read" },
      { name: "graph.neighbors", description: "n", mode: "read" },
    ],
    ops,
    producers: [stubProducer],
    lifecycle: new AbortController().signal,
    resolveSource: () => Promise.resolve({ kind: "git", repository: ".", commitSha: "deadbeef", files: [] }),
  });
  const runOp = buildFillProvider(svc).operations.find((o) => o.name === fillRun.name);
  assert.ok(runOp);
  return runOp;
};

const makeDiagCtx = (ops: Operations, allowedOperations: readonly string[]): OperationContext => ({
  principal: { id: "alice" },
  workspaceId: "ws-1",
  revision: "1",
  opaque: {},
  signal: new AbortController().signal,
  runPrincipal: {
    runId: "r-diag",
    workspaceId: "ws-1",
    automationId: "rule-1",
    principalId: "alice",
    expiresAt: futureIso(),
    allowedOperations,
    writeOperations: ["fill.run"],
  },
  scopedInvoke: (n, inp, sg) => ops.invoke(n, inp, sg),
});

const makeDiagOps = (invoke: Operations["invoke"]): Operations => ({
  list: () => ["graph.search", "graph.neighbors"],
  describe: (name) =>
    name === graphOperation.search.name || name === graphOperation.neighbors.name
      ? { name, owner: "g", description: name }
      : undefined,
  invoke,
});

type FillOut = {
  value: { status: string; nodesWritten: number; edgesWritten: number; problems: { message: string }[] };
};

void test("fill.run preserves specific AiError(forbidden) on open() and falls back when empty", async () => {
  const ops = makeDiagOps(() => Promise.resolve({}));
  const runWith = async (err: AiError) => {
    const out = (await makeFillOp({ open: () => Promise.reject(err) }, ops).handler(
      { source: { kind: "git-repo", path: "." }, producers: ["agent"] },
      makeDiagCtx(ops, ["fill.run", "graph.search"]),
    )) as FillOut;
    return out.value;
  };
  const specific = await runWith(new AiError("forbidden", "Tool not permitted (graph.neighbors)"));
  assert.equal(specific.status, "failed");
  assert.equal(specific.problems[0]?.message, "AI forbidden: Tool not permitted (graph.neighbors)");

  const fallback = await runWith(new AiError("forbidden", "   "));
  assert.equal(fallback.status, "failed");
  assert.equal(fallback.problems[0]?.message, "AI or required graph read permission unavailable (ai.use / graph.read)");
});

const callMcpTool = async (
  client: Parameters<McpOverAcpCaller["request"]>[0],
  mcpServerId: string,
  sessionId: string,
  name: string,
): Promise<{ isError?: boolean; content?: { text?: string }[] }> => {
  const caller = new McpOverAcpCaller({ clientInfo: { name: "mock-agent", version: "1" } });
  const env = (await caller.request(client, mcpServerId, "tools/call", { name, arguments: {} }, { sessionId })) as {
    result?: { isError?: boolean; content?: { text?: string }[] };
    isError?: boolean;
    content?: { text?: string }[];
  };
  return env.result ?? env;
};

const openPreExecSession = async (ai: Ai, denied: string[], onExec: () => void) => {
  const sess = await ai.open(
    {
      runId: "r-grant-pre-exec",
      goal: "g",
      tools: [{ name: "graph.neighbors", description: "n", mode: "read" }],
      principal: mkPrincipal("r-grant-pre-exec", {
        allowedOperations: ["graph.search"],
        writeOperations: [],
      }),
      executeTool: () => {
        onExec();
        return Promise.resolve({ ok: true });
      },
      onToolDenied: (reason) => {
        denied.push(reason);
      },
    },
    new AbortController().signal,
  );
  await sess.run({ onEvent: () => undefined }, new AbortController().signal);
  await sess.close();
};

void test("real ACP/MCP -> grant denial reports onToolDenied before executor runs", async () => {
  const denied: string[] = [];
  let execCalls = 0;
  let mcpText = "";
  await withAcp(
    async ({ client, mcpServerId, sessionId }) => {
      const res = await callMcpTool(client, mcpServerId, sessionId, "graph.neighbors");
      assert.equal(res.isError, true);
      mcpText = res.content?.[0]?.text ?? "";
      return { stopReason: "end_turn" };
    },
    {},
    (ai) =>
      openPreExecSession(ai, denied, () => {
        execCalls += 1;
      }),
  );
  assert.equal(execCalls, 0);
  assert.equal(mcpText, "Tool not permitted (graph.neighbors)");
  assert.deepEqual(denied, ["Tool not permitted (graph.neighbors)"]);
});

void test("real ACP/MCP -> grant -> fill.run preserves terminal reason and reports tool denial separately", async () => {
  const runCase = async (terminal: "provider_error" | "cancelled") => {
    let out: FillOut | undefined;
    await withAcp(
      async ({ client, mcpServerId, sessionId }) => {
        const res = await callMcpTool(client, mcpServerId, sessionId, "graph.neighbors");
        assert.equal(res.isError, true);
        assert.equal(res.content?.[0]?.text, "Tool not permitted (graph.neighbors)");
        if (terminal === "provider_error") throw new Error("provider boom");
        return { stopReason: "cancelled" };
      },
      {},
      async (ai) => {
        const ops = makeDiagOps((name) =>
          name === graphOperation.neighbors.name
            ? Promise.reject(new AiError("forbidden", "Tool not permitted (graph.neighbors)"))
            : Promise.resolve({ items: [] }),
        );
        out = (await makeFillOp(ai, ops).handler(
          { source: { kind: "git-repo", path: "." }, producers: ["agent"] },
          makeDiagCtx(ops, ["fill.run", "graph.search", "graph.neighbors"]),
        )) as FillOut;
      },
    );
    assert.ok(out);
    return out.value;
  };

  const failed = await runCase("provider_error");
  assert.equal(failed.status, "failed");
  assert.equal(failed.problems[0]?.message, "AI request failed (provider_error)");
  assert.equal(failed.problems[1]?.message, "Last denied tool: Tool not permitted (graph.neighbors)");

  const cancelled = await runCase("cancelled");
  assert.equal(cancelled.problems[0]?.message, "AI request failed (cancelled)");
  assert.equal(cancelled.problems[1]?.message, "Last denied tool: Tool not permitted (graph.neighbors)");
});

const emitComplete = async (observer: AiRunObserver, runId: string, proposals: readonly GraphRow[]) => {
  const sample = { scope: "run" as const, sequence: 1, source: "mock", mode: "delta" as const, totalTokens: 1 };
  const ts = new Date().toISOString();
  await observer.onEvent({ runId, sequence: 1, kind: "usage", timestamp: ts, usage: sample });
  await observer.onEvent({
    runId,
    sequence: 2,
    kind: "message",
    timestamp: ts,
    text: JSON.stringify({ status: "complete", proposals }),
  });
  return {
    runId,
    outcome: "completed" as const,
    usage: { status: "complete" as const, totalTokens: 1, samples: [sample] },
    finalSequence: 2,
  };
};

const makeProdAuthority = (workspaceId: string, principalId: string, permissions: readonly string[]) => {
  const rule: AutomationRule = {
    ruleId: "auto-fill-1",
    revision: "1",
    name: "fill-grant-prod",
    workspaceId,
    principalId,
    operation: "fill.run",
    permissions,
    input: {},
    enabled: true,
    trigger: { manual: true },
  };
  const now = new Date().toISOString();
  const run: AutomationRun = {
    runId: "fill-grant-prod-1",
    ruleId: rule.ruleId,
    ruleRevision: "1",
    name: "fill-grant-prod",
    workspaceId,
    principalId,
    status: "running",
    startedAt: now,
  };
  return buildRunAuthority(rule, run, [...AGENT_PREFIXES, "statement"]);
};

const documentPage = z.object({ items: z.array(z.object({ id: z.string() })) });
const firstDocId = (raw: Awaited<ReturnType<Operations["invoke"]>>) =>
  documentPage.safeParse(raw).data?.items[0]?.id ?? "";

const serviceProposals = (docId: string) => {
  const citation = { id: docId, lineStart: 1, lineEnd: 1 };
  return [
    ...["api", "worker"].map((service) => ({
      fact: {
        intent: "entity",
        entityKind: "code.service",
        ref: `svc-${service}`,
        fields: { name: `${service}-service`, purpose: "The graph stores nodes." },
      },
      citation,
    })),
    {
      fact: {
        intent: "relation",
        relationType: "dependsOn",
        fromKind: "code.service",
        fromRef: "svc-api",
        toKind: "code.service",
        toRef: "svc-worker",
      },
      citation,
    },
    ...["svc-api", "svc-worker"].map((fromRef) => ({
      fact: {
        intent: "relation",
        relationType: "service-system",
        fromKind: "code.service",
        fromRef,
        toKind: "c4.software-system",
        toRef: "system",
        toWhere: { name: "Example system" },
      },
      citation,
    })),
  ];
};

const makeProdMock = (expectedReads: readonly string[], state: { neighborsOk: boolean; batchGetOk: boolean }) => {
  const mock: MockRunFn = async ({ open, observer, signal }) => {
    const grant = open.mcpGrant;
    assert.ok(grant);
    const seen = grant.tools.map((t) => t.name).sort();
    assert.deepEqual(seen, expectedReads);
    assert.ok(!seen.includes(graphOperation.read.name));
    state.neighborsOk = typeof (await grant.call("graph.neighbors", { id: "missing" }, signal)).output === "object";
    state.batchGetOk = typeof (await grant.call("graph.batch_get", { ids: ["missing"] }, signal)).output === "object";
    await assertForbidden(() => grant.call("service.upsert", {}, signal), "Tool not registered in grant (unknown)");
    const docId = firstDocId((await grant.call("graph.search", { type: "document", query: "README" }, signal)).output);
    assert.ok(docId, "fixture README document must exist in graph");
    return emitComplete(observer, open.runId, serviceProposals(docId));
  };
  return mock;
};

const verifyPersistedService = async (ops: Operations) => {
  const found = await graphOperation.search.call(ops, { type: "service", query: "api-service" });
  const apiId = found.items[0]?.id;
  assert.ok(apiId, "api-service must be persisted in graph");
  const serviceNeighbors = defineEntityTestOperation(
    graphOperation.neighbors.name,
    z.object({
      edges: z.array(z.object({ type: z.string() })).optional(),
      items: graphValue.array().optional(),
    }),
  );
  const nbrs = await serviceNeighbors.call(ops, { id: apiId });
  assert.ok(
    (nbrs.edges?.some((e) => e.type === "dependsOn") ?? false) || (nbrs.items?.length ?? 0) > 0,
    `expected dependsOn neighbor for api-service, got ${JSON.stringify(nbrs)}`,
  );
};

async function seedExistingSystem(
  storage: GraphStorage,
  access: ReturnType<ReturnType<typeof makeKWithHost>["host"]["current"]>,
) {
  const id = await entityId("software-system", ["Example system", null]);
  const entity = { id, entityType: "software-system", name: "Example system", version: 1 };
  const scope = { graphId: access.workspaceId, subject: access.principal.id, revision: access.revision };
  const result = await storage.transaction(scope, access.signal, (tx) =>
    tx.upsert([
      {
        id: `node:${id}`,
        validFrom: "2026-12-20T00:00:00.000Z",
        fact: { kind: "node", value: entity, ownerCreated: true },
      },
    ]),
  );
  assert.equal(result.outcome, "committed");
}

void test("automation buildRunAuthority exposes all 7 read tools, rejects direct ACP writes, and writes valid entity+relation via Fill", async () => {
  const expectedReads = progressiveReadToolSchemas()
    .map((t) => t.name)
    .sort();
  assert.equal(expectedReads.length, 7);
  const state = { neighborsOk: false, batchGetOk: false };
  const fx = makeMdFixture();
  const { kernel, host } = makeKWithHost(makeProdMock(expectedReads, state), { ground: prepareProposedStatement });
  await kernel.start();
  try {
    const access = host.current();
    const authority = makeProdAuthority(access.workspaceId, access.principal.id, access.permissions);
    await kernel.use(operations, async (ops) => {
      const invokeFill = (input: GraphRow) =>
        kernel.use(scopedOperations, (sc) =>
          sc.invoke(authority, access.permissions, fillRun.name, input, new AbortController().signal, () => undefined),
        ) as Promise<FillOut>;
      const seed = await invokeFill({ source: { kind: "git-repo", path: fx.dir }, producers: ["markdown"] });
      assert.equal(seed.value.status, "completed", JSON.stringify(seed.value.problems));
      await kernel.use(graphStorage, (storage) => seedExistingSystem(storage, access));
      const report = await invokeFill({
        source: { kind: "git-repo", path: fx.dir },
        producers: ["agent"],
        kinds: ["code.service", "c4.software-system"],
      });
      assert.equal(report.value.status, "completed", JSON.stringify(report.value.problems));
      assert.ok(report.value.nodesWritten >= 2, `expected >=2 nodes written, got ${String(report.value.nodesWritten)}`);
      assert.ok(report.value.edgesWritten >= 1, `expected >=1 edges written, got ${String(report.value.edgesWritten)}`);
      await verifyPersistedService(ops);
    });
  } finally {
    await kernel.stop();
    fx.cleanup();
  }
  assert.equal(state.neighborsOk, true);
  assert.equal(state.batchGetOk, true);
});
