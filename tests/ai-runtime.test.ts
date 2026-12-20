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

function driverPlugin(id: string, turn: (maxTotalTokens: number, signal: AbortSignal) => Promise<AiTurnResult>): Plugin {
  const token = aiProvider(id);
  const provider: AiProvider = {
    driverId: id,
    open: () => Promise.resolve({ turn: (_in, o, sig) => turn(o.maxTotalTokens, sig), close: () => Promise.resolve() }),
  };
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
const probeRemaining = async (store: AiStore, requestId: string, limitTokens = 100) => {
  const r = await store.reserve(
    { workspaceId: "ws-1", consumerId: "probe", requestId, reservationId: `probe:${crypto.randomUUID()}`, tokens: 0, limitTokens },
    sig(),
  );
  return r.remainingTokens;
};

void test("AI works without graph, stays disabled on cold start, and rejects foreign token", async () => {
  const host = makeMutableHost();
  const cold = standaloneAiKernel(host, [], () => Promise.reject(new Error("must not call")));
  await cold.start();
  try {
    await cold.use(aiFor("consumer-a"), (ai) =>
      assert.rejects(
        () => ai.open({ requestId: "r-cold", instructions: "hi", tools: [], budget: BUDGET }, sig()),
        (err: unknown) => err instanceof AiError && err.code === "ai_disabled",
      ),
    );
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
      const s = await ai.open({ requestId: "r-ok", instructions: "hi", tools: [], budget: BUDGET }, sig());
      try {
        return await s.turn({ kind: "text", text: "ping" }, sig());
      } finally {
        await s.close();
      }
    });
    assert.deepEqual(out, { output: { kind: "text", text: "ok" }, usage: { kind: "reported", totalTokens: 7 } });
  } finally {
    await active.stop();
  }
});

type Mode = "parallel" | "unknown" | "overspend" | "cancel-usage" | "revoke-post";

async function checkCases(ai: Ai, store: AiStore, host: ReturnType<typeof makeMutableHost>, release: () => void, setMode: (m: Mode) => void) {
  const [s1, s2] = [
    await ai.open({ requestId: "shared-req", instructions: "i", tools: [], budget: BUDGET }, sig()),
    await ai.open({ requestId: "shared-req", instructions: "i", tools: [], budget: BUDGET }, sig()),
  ];
  const [p1, p2] = [s1.turn({ kind: "text", text: "1" }, sig()), s2.turn({ kind: "text", text: "2" }, sig())];
  release();
  const settled = await Promise.allSettled([p1, p2]);
  assert.deepEqual([settled.filter((r) => r.status === "fulfilled").length, settled.filter((r) => r.status === "rejected").length], [1, 1]);
  await Promise.all([s1.close(), s2.close()]);

  setMode("unknown");
  const su = await ai.open({ requestId: "u-req", instructions: "i", tools: [], budget: BUDGET }, sig());
  await assert.rejects(() => su.turn({ kind: "text", text: "1" }, sig()), (e: unknown) => e instanceof AiError && e.code === "usage_unknown");
  assert.equal(await probeRemaining(store, "u-req"), 0);
  await assert.rejects(() => su.turn({ kind: "text", text: "2" }, sig()), (e: unknown) => e instanceof AiError && e.code === "budget_exceeded");
  await su.close();

  setMode("overspend");
  const so = await ai.open({ requestId: "over-req", instructions: "i", tools: [], budget: BUDGET }, sig());
  await assert.rejects(() => so.turn({ kind: "text", text: "1" }, sig()), (e: unknown) => e instanceof AiError && e.code === "budget_exceeded");
  assert.equal(await probeRemaining(store, "over-req", 200), 50);
  await so.close();

  setMode("cancel-usage");
  const sc = await ai.open({ requestId: "cancel-req", instructions: "i", tools: [], budget: BUDGET }, sig());
  const pending = sc.turn({ kind: "text", text: "1" }, sig());
  host.update({ permissions: [] });
  await assert.rejects(() => pending, (e: unknown) => e instanceof AiError && e.code === "cancelled");
  assert.equal(await probeRemaining(store, "cancel-req"), 97);
  await sc.close();

  host.update({ permissions: ["ai.use"] });
  setMode("revoke-post");
  const sr = await ai.open({ requestId: "rev-post-req", instructions: "i", tools: [], budget: BUDGET }, sig());
  await assert.rejects(() => sr.turn({ kind: "text", text: "1" }, sig()), (e: unknown) => e instanceof AiError && e.code === "access_revoked");
  assert.equal(await probeRemaining(store, "rev-post-req"), 75);
  await sr.close();
}

void test("parallel spend, unknown usage rejection, overspend, and exact settlement on cancel/revoke", async () => {
  const host = makeMutableHost();
  const policy: AiPolicy = { workspaceId: "ws-1", enabled: true, profileId: "p1", driverId: "mock" };
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let mode: Mode = "parallel";
  const k = standaloneAiKernel(host, [policy], async (_max, s) => {
    if (mode === "parallel") return (await gate, { output: { kind: "text", text: "p" }, usage: { kind: "reported", totalTokens: 60 } });
    if (mode === "unknown") return { output: { kind: "text", text: "u" }, usage: { kind: "unknown" } };
    if (mode === "overspend") return { output: { kind: "text", text: "o" }, usage: { kind: "reported", totalTokens: 150 } };
    if (mode === "revoke-post") {
      host.update({ permissions: [] });
      return { output: { kind: "text", text: "r" }, usage: { kind: "reported", totalTokens: 25 } };
    }
    if (s.aborted) throw new AiError("cancelled", "aborted", { kind: "reported", totalTokens: 3 });
    return await new Promise<AiTurnResult>((_, reject) => {
      s.addEventListener("abort", () => reject(new AiError("cancelled", "aborted", { kind: "reported", totalTokens: 3 })));
    });
  });
  await k.start();
  try {
    await k.use(aiStore, (store) => k.use(aiFor("consumer-a"), (ai) => checkCases(ai, store, host, release, (m) => void (mode = m))));
  } finally {
    await k.stop();
  }
});

void test("in-memory AI store indexes reservations by (workspaceId, requestId)", async () => {
  const k = createKernel({ plugins: [createMemoryAiStorage()], grants: { "ai-storage-memory": { read: [], provide: [aiStore.name] } } });
  await k.start();
  try {
    await k.use(aiStore, async (store) => {
      for (let i = 0; i < 2000; i++) {
        await store.reserve({ workspaceId: `ws-${String(i % 10)}`, consumerId: "c", requestId: `other-${String(i)}`, reservationId: `r-${String(i)}`, tokens: 50, limitTokens: 100 }, sig());
      }
      const r1 = await store.reserve({ workspaceId: "ws-1", consumerId: "c", requestId: "target", reservationId: "t-1", tokens: 40, limitTokens: 100 }, sig());
      assert.deepEqual(r1, { outcome: "reserved", remainingTokens: 60 });
      await store.settle({ workspaceId: "ws-1", reservationId: "t-1", usage: { kind: "reported", totalTokens: 12 } }, sig());
      assert.equal(await probeRemaining(store, "target"), 88);
    });
  } finally {
    await k.stop();
  }
});
