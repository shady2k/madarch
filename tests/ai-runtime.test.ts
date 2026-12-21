import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AiError,
  aiFor,
  aiProvider,
  aiStore,
  type Ai,
  type AiPolicy,
  type AiProvider,
  type AiStore,
  type AiTurnResult,
} from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";
function makeMutableHost(perms: readonly string[] = ["ai.use"], workspaceId = "ws-1") {
  let state = {
    principal: { id: "alice" },
    workspaceId,
    revision: "1",
    permissions: perms,
    signal: new AbortController().signal,
  };
  const listeners = new Set<() => void>();
  return {
    current: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    update: (patch: Partial<typeof state>) => {
      state = { ...state, ...patch };
      for (const fn of listeners) fn();
    },
  };
}
function driverPlugin(
  id: string,
  turn: (maxTotalTokens: number, signal: AbortSignal) => Promise<AiTurnResult>,
): Plugin {
  const [token, provider]: [ReturnType<typeof aiProvider>, AiProvider] = [
    aiProvider(id),
    {
      driverId: id,
      open: () => Promise.resolve({ turn: (_in, o, s) => turn(o.maxTotalTokens, s), close: () => Promise.resolve() }),
    },
  ];
  return {
    manifest: { id: `ai.${id}`, requires: [], provides: [token.name] },
    setup: (ctx) => {
      ctx.provide(token, provider);
    },
  };
}
function standaloneAiKernel(
  host: ReturnType<typeof makeMutableHost>,
  policies: readonly AiPolicy[],
  turn: (maxTotalTokens: number, signal: AbortSignal) => Promise<AiTurnResult>,
) {
  const [tokA, drv] = [aiFor("consumer-a"), aiProvider("mock")];
  return createKernel({
    plugins: [
      createMemoryAiStorage(policies),
      driverPlugin("mock", turn),
      createAiPlatform({ host, consumers: ["consumer-a"], driverIds: ["mock"] }),
    ],
    grants: {
      "ai-storage-memory": { read: [], provide: [aiStore.name] },
      "ai.mock": { read: [], provide: [drv.name] },
      "platform.ai": { read: [aiStore.name, drv.name], provide: [tokA.name] },
    },
  });
}
const BUDGET = { maxTurns: 4, maxTokens: 100, timeoutMs: 2000 };
const sig = () => new AbortController().signal;
const openReq = (ai: Ai, requestId: string) =>
  ai.open({ requestId, instructions: "i", tools: [], budget: BUDGET }, sig());
const probeRemaining = async (store: AiStore, requestId: string, limitTokens = 100) =>
  (
    await store.reserve(
      {
        workspaceId: "ws-1",
        consumerId: "probe",
        requestId,
        reservationId: `p:${crypto.randomUUID()}`,
        tokens: 0,
        limitTokens,
      },
      sig(),
    )
  ).remainingTokens;
const isErr = (code: AiError["code"]) => (e: unknown) => e instanceof AiError && e.code === code;
const textIn = (text: string) => ({ kind: "text" as const, text });
void test("AI works without graph, stays disabled on cold start, and rejects foreign token", async () => {
  const host = makeMutableHost();
  const cold = standaloneAiKernel(host, [], () => Promise.reject(new Error("must not call")));
  await cold.start();
  try {
    await cold.use(aiFor("consumer-a"), (ai) => assert.rejects(() => openReq(ai, "r-cold"), isErr("ai_disabled")));
    await assert.rejects(() => cold.use(aiFor("consumer-b"), () => Promise.resolve()));
  } finally {
    await cold.stop();
  }
  const active = standaloneAiKernel(
    host,
    [{ workspaceId: "ws-1", enabled: true, profileId: "p1", driverId: "mock" }],
    () => Promise.resolve({ output: { kind: "text", text: "ok" }, usage: { kind: "reported", totalTokens: 7 } }),
  );
  await active.start();
  try {
    const out = await active.use(aiFor("consumer-a"), async (ai) => {
      const s = await openReq(ai, "r-ok");
      const res = await s.turn(textIn("ping"), sig());
      await s.close();
      return res;
    });
    assert.deepEqual(out, { output: { kind: "text", text: "ok" }, usage: { kind: "reported", totalTokens: 7 } });
  } finally {
    await active.stop();
  }
});
type Mode = "parallel" | "unknown" | "overspend" | "cancel-usage" | "revoke-post" | "parse-err";
async function checkBudgetCases(ai: Ai, store: AiStore, release: (v: undefined) => void, setMode: (m: Mode) => void) {
  const [s1, s2] = [await openReq(ai, "shared-req"), await openReq(ai, "shared-req")];
  const [p1, p2] = [s1.turn({ kind: "text", text: "1" }, sig()), s2.turn({ kind: "text", text: "2" }, sig())];
  release(undefined);
  const settled = await Promise.allSettled([p1, p2]);
  assert.deepEqual(
    [settled.filter((r) => r.status === "fulfilled").length, settled.filter((r) => r.status === "rejected").length],
    [1, 1],
  );
  await Promise.all([s1.close(), s2.close()]);
  setMode("unknown");
  const su = await openReq(ai, "u-req");
  await assert.rejects(() => su.turn(textIn("1"), sig()), isErr("usage_unknown"));
  assert.equal(await probeRemaining(store, "u-req"), 0);
  await assert.rejects(() => su.turn(textIn("2"), sig()), isErr("provider_error"));
  await su.close();
  setMode("overspend");
  const so = await openReq(ai, "over-req");
  const over = await so.turn(textIn("1"), sig());
  assert.equal(over.output.kind, "text");
  assert.deepEqual(over.usage, { kind: "reported", totalTokens: 150 });
  await assert.rejects(() => so.turn(textIn("2"), sig()), isErr("provider_error"));
  assert.equal(await probeRemaining(store, "over-req", 200), 50);
  await so.close();
}
async function checkSettleCases(
  ai: Ai,
  store: AiStore,
  host: ReturnType<typeof makeMutableHost>,
  setMode: (m: Mode) => void,
  entered: Promise<void>,
) {
  setMode("cancel-usage");
  const sc = await openReq(ai, "cancel-req");
  const pending = sc.turn(textIn("1"), sig());
  await entered;
  host.update({ permissions: [] });
  await assert.rejects(() => pending, isErr("cancelled"));
  assert.equal(await probeRemaining(store, "cancel-req"), 97);
  await sc.close();
  host.update({ permissions: ["ai.use"] });
  setMode("revoke-post");
  const sr = await openReq(ai, "rev-post-req");
  await assert.rejects(() => sr.turn(textIn("1"), sig()), isErr("access_revoked"));
  assert.equal(await probeRemaining(store, "rev-post-req"), 75);
  await sr.close();
  host.update({ permissions: ["ai.use"] });
  setMode("parse-err");
  const sp = await ai.open(
    { requestId: "parse-req", instructions: "i", tools: [], budget: { ...BUDGET, maxTurns: 1 } },
    sig(),
  );
  await assert.rejects(() => sp.turn(textIn("1"), sig()), isErr("provider_error"));
  assert.equal(await probeRemaining(store, "parse-req"), 85);
  await assert.rejects(() => sp.turn(textIn("2"), sig()), isErr("provider_error"));
  await sp.close();
}
function makeTurnHandler(
  host: ReturnType<typeof makeMutableHost>,
  gate: Promise<void>,
  getMode: () => Mode,
  entered: (v: undefined) => void,
) {
  return async (_max: number, s: AbortSignal): Promise<AiTurnResult> => {
    const mode = getMode();
    if (mode === "parallel")
      return (await gate, { output: { kind: "text", text: "p" }, usage: { kind: "reported", totalTokens: 60 } });
    if (mode === "unknown") return { output: { kind: "text", text: "u" }, usage: { kind: "unknown" } };
    if (mode === "overspend")
      return { output: { kind: "text", text: "o" }, usage: { kind: "reported", totalTokens: 150 } };
    if (mode === "revoke-post") {
      host.update({ permissions: [] });
      return { output: { kind: "text", text: "r" }, usage: { kind: "reported", totalTokens: 25 } };
    }
    if (mode === "parse-err") {
      throw new AiError("provider_error", "Invalid tool call arguments JSON", { kind: "reported", totalTokens: 15 });
    }
    entered(undefined);
    if (s.aborted) throw new AiError("cancelled", "aborted", { kind: "reported", totalTokens: 3 });
    return await new Promise<AiTurnResult>((_, reject) => {
      s.addEventListener("abort", () => {
        reject(new AiError("cancelled", "aborted", { kind: "reported", totalTokens: 3 }));
      });
    });
  };
}
void test("parallel spend, unknown usage, overspend, cancel/revoke settlement, and indexed memory store", async () => {
  const host = makeMutableHost();
  const { promise: gate, resolve: resolveGate } = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<undefined>();
  let mode: Mode = "parallel";
  const k = standaloneAiKernel(
    host,
    [{ workspaceId: "ws-1", enabled: true, profileId: "p1", driverId: "mock" }],
    makeTurnHandler(host, gate, () => mode, entered.resolve),
  );
  await k.start();
  try {
    const setMode = (m: Mode) => {
      mode = m;
    };
    await k.use(aiStore, (store) =>
      k.use(aiFor("consumer-a"), async (ai) => {
        await checkBudgetCases(ai, store, resolveGate, setMode);
        await checkSettleCases(ai, store, host, setMode, entered.promise);
      }),
    );
  } finally {
    await k.stop();
  }
});
