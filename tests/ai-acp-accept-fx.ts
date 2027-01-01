import { graphOperationsClient } from "../packages/contracts/graph/src/operations.ts";
import { fixtureFillRun } from "../test-support/fill-test-operations.ts";
import type { EventLogEntry } from "../packages/contracts/event-log/src/index.ts";
import assert from "node:assert/strict";
import { McpOverAcpCaller } from "../plugins/ai/acp/node_modules/@agentclientprotocol/sdk/dist/v1/unstable/acp.js";
import { buildAiWiring } from "../apps/madarch/src/ai.ts";
import { buildRuntimeWiring } from "../apps/madarch/src/graph-wiring.ts";
import { readHost } from "../apps/madarch/src/host.ts";
import type { OperationReceipt } from "../packages/contracts/operation-receipt/src/index.ts";
import {
  operations,
  scopedOperations,
  type Operations,
  type RuleAuthority,
  type RunPrincipal,
} from "../packages/contracts/operations/src/index.ts";
import { storage, type Storage } from "../packages/contracts/storage/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createAcpProvider } from "../plugins/ai/acp/src/index.ts";
import { createMockAcpSpawner } from "./ai-acp-fixture.ts";
import { makeMdFixture } from "./fill-md-fixture.ts";

type LogItem = EventLogEntry & { readonly seq: number };
const WS = "ai-accept-ws";
const PREFIXES = ["service", "symbol", "repository", "file", "statement", "software-system"] as const;
const ALLOW = [
  "fill.run",
  "graph.schema",
  "graph.search",
  "graph.show",
  "graph.text",
  ...PREFIXES.flatMap((p) => [`${p}.schema`, `${p}.resolve`, `${p}.upsert`, `${p}.relation.link`]),
];
const WRITES = ["fill.run", ...PREFIXES.flatMap((p) => [`${p}.upsert`, `${p}.relation.link`])];
const acceptHost = () =>
  readHost({
    MADARCH_HOST_ACCESS: JSON.stringify({
      workspaceId: WS,
      principal: { id: "auto-actor" },
      revision: "1",
      permissions: [
        "ai.use",
        "fill.read",
        "fill.write",
        "graph.read",
        ...PREFIXES.flatMap((p) => [`${p}.read`, `${p}.write`]),
      ],
    }),
  });
const toEvent = (r: OperationReceipt) => ({
  id: r.id,
  workspaceId: r.workspaceId,
  topic: "operation.receipt",
  ...(r.runId && { entityType: "automation.run", entityId: r.runId }),
  ...(r.audit && { audit: r.audit }),
  summary: `${r.operation} (${r.outcome})`,
  payload: {
    runId: r.runId,
    automationId: r.automationId,

    operation: r.operation,
    mode: r.mode,
    args: r.safeArgs,
    resultDigest: r.resultDigest,
    outcome: r.outcome,
    timestamp: r.occurredAt,
  },
  occurredAt: r.occurredAt,
});
const makeEventLog = (rows: LogItem[], failAppend: () => boolean): NonNullable<Storage["eventLog"]> => ({
  initialize: () => Promise.resolve(),
  append(_tx, entries) {
    if (failAppend()) return Promise.reject(new Error("audit_down"));
    for (const e of entries) rows.push({ ...e, seq: rows.length + 1 });
    return Promise.resolve();
  },
  list: (q) =>
    Promise.resolve({
      items: rows.filter((r) => r.workspaceId === q.workspaceId && (!q.topic || r.topic === q.topic)),
    }),
});
const mockStorage = (failAppend: () => boolean) => {
  const rows: LogItem[] = [];
  const svc: Storage = {
    transaction: () => Promise.resolve({ outcome: "rolled_back", cause: new Error("unused") }),
    outbox: {
      initialize: () => Promise.resolve(),
      stage: () => Promise.resolve(),
      relay: () => Promise.resolve(0),
      execute: () => Promise.resolve({ rows: [] }),
    },
    migrate: () => Promise.resolve(),
  };
  const eventLog = makeEventLog(rows, failAppend);
  const plugin: Plugin = {
    manifest: { version: "0.1.0", id: "mock-storage", requires: [], provides: [storage] },
    setup: (ctx) => void ctx.provide(storage, { ...svc, eventLog }),
  };
  return { plugin, rows, eventLog };
};
const baseRp = (runId: string, ruleId: string): RunPrincipal => ({
  runId,
  workspaceId: WS,
  automationId: ruleId,
  principalId: "auto-actor",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  allowedOperations: ALLOW,
  writeOperations: WRITES,
});
export const authFor = (runId: string, patch?: Partial<RunPrincipal> & { ruleId?: string }): RuleAuthority => {
  const { ruleId = "rule-accept", ...rest } = patch ?? {};
  return {
    ruleId,
    workspaceId: WS,
    principalId: "auto-actor",
    runId,
    runPrincipal: { ...baseRp(runId, ruleId), ...rest },
  };
};
const proposalJson = (promptText: string, docId: string) => {
  const init = JSON.parse(
    (JSON.parse(promptText) as { context: { initialMessage: string } }).context.initialMessage,
  ) as {
    inventory: { kinds: { kind: string; schema: { prefix: string } }[] };
  };
  const svc = init.inventory.kinds.find((k) => k.schema.prefix === "service");
  const sys = init.inventory.kinds.find((k) => k.schema.prefix === "software-system");
  assert.ok(svc);
  const citation = { id: docId, lineStart: 1, lineEnd: 1 };
  return JSON.stringify({
    status: "complete",
    proposals: [
      {
        fact: {
          intent: "entity",
          ref: "svc-a",
          entityKind: svc.kind,
          fields: { name: "Chunked Service", purpose: "Provides chunked service" },
        },
        citation,
      },
      ...(sys
        ? [
            {
              fact: {
                intent: "relation",
                relationType: "service-system",
                fromRef: "svc-a",
                fromKind: svc.kind,
                toRef: "sys-a",
                toKind: sys.kind,
                toWhere: { name: "Core system" },
              },
              citation,
            },
          ]
        : []),
    ],
  });
};
export type LateMcpCall = () => ReturnType<McpOverAcpCaller["request"]>;
type ChunkOpts = { onMcp?: (call: LateMcpCall) => void; stopReason?: string; afterChunks?: () => void };
type MockCtx = Parameters<Parameters<typeof createMockAcpSpawner>[0]>[0];
const sendChunks = async (notify: MockCtx["notify"], full: string) => {
  const [p1, p2] = [Math.floor(full.length / 3), Math.floor((full.length * 2) / 3)];
  for (const text of [full.slice(0, p1), full.slice(p1, p2), full.slice(p2)])
    await notify({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
};
const USAGE_12 = {
  sessionUpdate: "usage_update",
  used: 12,
  size: 1000,
  _meta: { madarchUsage: { scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 12 } },
};
export const chunkedBehavior =
  (docId: () => string, opts: ChunkOpts = {}) =>
  async ({ promptText, client, mcpServerId, sessionId, notify }: MockCtx) => {
    const caller = new McpOverAcpCaller({ clientInfo: { name: "accept-agent", version: "1" } });
    opts.onMcp?.(() =>
      caller.request(
        client,
        mcpServerId,
        "tools/call",
        { name: "graph.search", arguments: { type: "symbol" } },
        { sessionId },
      ),
    );
    await sendChunks(notify, proposalJson(promptText, docId()));
    opts.afterChunks?.();
    await notify(USAGE_12);
    return { stopReason: opts.stopReason ?? "end_turn" };
  };
export async function setupAcceptKernel(
  behavior: Parameters<typeof createMockAcpSpawner>[0],
  failAppend = () => false,
) {
  const [host, st] = [acceptHost(), mockStorage(failAppend)];
  const onReceipt = {
    append: (r: OperationReceipt, sig: AbortSignal) => st.eventLog.append(undefined, [toEvent(r)], sig),
  };
  const { g, start, ops } = buildRuntimeWiring(host, "memory", false, { ruleHost: () => host, onReceipt });
  const profile = { id: "p-acp", command: "mock-acp", graceMs: 40, termMs: 40, killMs: 40 };
  const ai = buildAiWiring(host, undefined, {
    MADARCH_AI_PROFILES: JSON.stringify([profile]),
    MADARCH_AI_POLICIES: JSON.stringify([{ workspaceId: WS, enabled: true, profileId: "p-acp", driverId: "acp" }]),
  });
  const mock = createMockAcpSpawner(behavior);
  const plugins = ai.plugins.map((p) =>
    p.manifest.id === "ai.acp" ? createAcpProvider({ profiles: [profile], spawn: mock.spawn }) : p,
  );
  const grants = {
    ...ai.grants,
    ...g.grants,
    ...start.grants,
    "mock-storage": { read: [], provide: [storage] },
    operations: {
      read: [...g.opReads, ...start.opReads],
      provide: [
        { name: "operations", version: "1.0.0" },
        { name: "operations.registry", version: "1.0.0" },
        { name: "operations.scoped", version: "1.0.0" },
      ],
    },
  };
  const k = createKernel({ plugins: [st.plugin, ...plugins, ...g.plugins, ...start.plugins, ops], grants });
  await k.start();
  return { k, host, rows: st.rows };
}
export const seedDoc = (k: ReturnType<typeof createKernel>) =>
  k.use(operations, async (ops: Operations) => {
    await fixtureFillRun.dispatch.call(ops, { source: { kind: "git-repo", revision: "HEAD" } });
    const found = await graphOperationsClient(ops).search({ type: "symbol", fields: { name: "search" } });
    const id = found.items[0]?.id;
    const d = typeof id === "string" ? id : undefined;
    assert.ok(d);
    return d;
  });
export const withRoot = async (fn: () => Promise<void>) => {
  const [fx, prev] = [makeMdFixture(), process.env.MADARCH_FILL_SOURCE_ROOT];
  process.env.MADARCH_FILL_SOURCE_ROOT = fx.dir;
  try {
    await fn();
  } finally {
    if (prev === undefined) delete process.env.MADARCH_FILL_SOURCE_ROOT;
    else process.env.MADARCH_FILL_SOURCE_ROOT = prev;
    fx.cleanup();
  }
};
export const invokeScoped = (
  k: ReturnType<typeof createKernel>,
  host: ReturnType<typeof acceptHost>,
  auth: RuleAuthority,
  op: string,
  inp: object,
  sig?: AbortSignal,
) =>
  k.use(scopedOperations, (sc) =>
    sc.invoke(auth, host.current().permissions, op, inp, sig ?? new AbortController().signal, () => undefined),
  );
