import { graphOperationsClient } from "../packages/contracts/graph/src/operations.ts";
import { fixtureFillRun } from "../test-support/fill-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { McpOverAcpCaller } from "../plugins/ai/acp/node_modules/@agentclientprotocol/sdk/dist/v1/unstable/acp.js";
import { buildAiWiring } from "../apps/madarch/src/ai.ts";
import { buildRuntimeWiring } from "../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import {
  operations,
  scopedOperations,
  type Operations,
  type RuleAuthority,
  operationRegistry,
} from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createAcpProvider } from "../plugins/ai/acp/src/index.ts";
import { createMockAcpSpawner } from "./ai-acp-fixture.ts";
import { assertLedger } from "./ai-wire-ledger.ts";
import { makeMdFixture } from "./fill-md-fixture.ts";

const ws = "ai-wire-acp";
const budget = { maxTokens: 24_000 };
const wireHost = () =>
  readHost({
    MADARCH_HOST_ACCESS: JSON.stringify({
      workspaceId: ws,
      principal: { id: "local-test" },
      revision: "1",
      permissions: [
        "ai.use",
        "fill.read",
        "fill.write",
        "graph.read",
        ...["service", "symbol", "repository", "file"].flatMap((p) => [`${p}.read`, `${p}.write`]),
      ],
    }),
  });

function makeScenarioBehavior(mode: "success" | "overspend" | "unknown", docId: () => string) {
  return async ({
    promptText,
    client,
    mcpServerId,
    sessionId,
    notify,
  }: Parameters<Parameters<typeof createMockAcpSpawner>[0]>[0]) => {
    const ctx = (JSON.parse(promptText) as { context: { initialMessage: string } }).context;
    const inv = (
      JSON.parse(ctx.initialMessage) as { inventory: { kinds: { kind: string; schema: { prefix: string } }[] } }
    ).inventory;
    const caller = new McpOverAcpCaller({ clientInfo: { name: "wire-agent", version: "1" } });
    const search = await caller.request(
      client,
      mcpServerId,
      "tools/call",
      { name: "graph.search", arguments: { type: "symbol", fields: { name: "search" } } },
      { sessionId },
    );
    assert.match(JSON.stringify(search), new RegExp(docId()));
    const svc = inv.kinds.find((k) => k.schema.prefix === "service");
    assert.ok(svc);
    const prop = {
      fact: { intent: "entity", ref: "service", entityKind: svc.kind, fields: { name: "Wire ACP Service" } },
      citation: { id: docId(), lineStart: 1, lineEnd: 1 },
    };
    const text = JSON.stringify({ status: "complete", proposals: [prop] });
    await notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
    if (mode !== "unknown")
      await notify({
        sessionUpdate: "usage_update",
        used: 16,
        size: 1000,
        _meta: { madarchUsage: { scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 16 } },
      });
    return { stopReason: mode === "overspend" ? "cancelled" : "end_turn" };
  };
}

const WIRE_PREFIXES = ["service", "symbol", "repository", "file"] as const;
const wireAuth = (host: ReturnType<typeof wireHost>, runId: string): RuleAuthority => {
  const a = host.current();
  const runPrincipal = {
    runId,
    workspaceId: a.workspaceId,
    automationId: "rule-wire",
    principalId: a.principal.id,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    allowedOperations: [
      "fill.run",
      "graph.schema",
      "graph.search",
      "graph.show",
      "graph.text",
      ...WIRE_PREFIXES.flatMap((p) => [`${p}.schema`, `${p}.resolve`, `${p}.upsert`, `${p}.relation.link`]),
    ],
    writeOperations: ["fill.run", ...WIRE_PREFIXES.flatMap((p) => [`${p}.upsert`, `${p}.relation.link`])],
  };
  return { ruleId: "rule-wire", workspaceId: a.workspaceId, principalId: a.principal.id, runId, runPrincipal };
};
async function runWireCase(
  mode: "success" | "overspend" | "unknown",
  k: ReturnType<typeof createKernel>,
  host: ReturnType<typeof wireHost>,
  setDoc: (d: string) => void,
) {
  await k.start();
  await k.use(operations, async (svc: Operations) => {
    await fixtureFillRun.dispatch.call(svc, { source: { kind: "git-repo", revision: "HEAD" } });
    const found = await graphOperationsClient(svc).search({ type: "symbol", fields: { name: "search" } });
    const d = found.items[0]?.id;
    assert.ok(typeof d === "string" && d.length > 0);
    setDoc(d);
    const res = await k.use(scopedOperations, (sc) =>
      fixtureFillRun.diagnostics.call(
        {
          invoke: (name, input, signal) =>
            sc.invoke(
              wireAuth(host, mode),
              host.current().permissions,
              name,
              input,
              signal ?? new AbortController().signal,
              () => undefined,
            ),
        },
        {
          source: { kind: "git-repo", revision: "HEAD" },
          requestId: mode,
          producers: ["agent"],
          budget: mode === "overspend" ? { maxTokens: 5 } : budget,
        },
      ),
    );
    assert.equal(res.value.nodesWritten, mode === "unknown" ? 0 : 1, JSON.stringify(res));
    if (mode === "overspend") assert.match(JSON.stringify(res.value.problems), /token budget/i);
    if (mode === "unknown") await assertLedger(k, mode, ws, 24_000, 16);
  });
}
for (const mode of ["success", "overspend", "unknown"] as const) {
  void test(`app fill + ACP provider + scoped MCP: ${mode}`, async () => {
    const fx = makeMdFixture();
    const prev = process.env.MADARCH_FILL_SOURCE_ROOT;
    process.env.MADARCH_FILL_SOURCE_ROOT = fx.dir;
    let doc = "";
    const host = wireHost();
    const onReceipt = { append: () => undefined };
    const { g, start, ops } = buildRuntimeWiring(host, "memory", false, { ruleHost: () => host, onReceipt });
    const profile = { id: "p-acp", command: "mock-acp", graceMs: 40, termMs: 40, killMs: 40 };
    const ai = buildAiWiring(host, undefined, {
      MADARCH_AI_PROFILES: JSON.stringify([profile]),
      MADARCH_AI_POLICIES: JSON.stringify([{ workspaceId: ws, enabled: true, profileId: "p-acp", driverId: "acp" }]),
    });
    const mock = createMockAcpSpawner(makeScenarioBehavior(mode, () => doc));
    const plugins = ai.plugins.map((p) =>
      p.manifest.id === "ai.acp" ? createAcpProvider({ profiles: [profile], spawn: mock.spawn }) : p,
    );
    const k = createKernel({
      plugins: [...plugins, ...g.plugins, ...start.plugins, ops],
      grants: {
        ...ai.grants,
        ...g.grants,
        ...start.grants,
        operations: {
          read: [...g.opReads, ...start.opReads],
          provide: [operations, operationRegistry, scopedOperations],
        },
      },
    });
    try {
      await runWireCase(mode, k, host, (d) => {
        doc = d;
      });
    } finally {
      await k.stop();
      if (prev === undefined) delete process.env.MADARCH_FILL_SOURCE_ROOT;
      else process.env.MADARCH_FILL_SOURCE_ROOT = prev;
      fx.cleanup();
    }
  });
}
