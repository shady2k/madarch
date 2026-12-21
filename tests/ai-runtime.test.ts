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
  type AiRunEvent,
  type AiRunObserver,
  type AiRunResult,
  type AiUsageSample,
} from "../packages/contracts/ai/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createAiPlatform } from "../plugins/platform/ai/src/index.ts";
import { createMemoryAiStorage } from "../plugins/storage/ai/src/index.ts";

const sig = () => new AbortController().signal;
const ts = () => new Date().toISOString();
const rp = (runId: string) => ({
  runId,
  workspaceId: "ws-1",
  automationId: "rule-1",
  principalId: "alice",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  allowedOperations: [],
  writeOperations: [],
});
const smp = (
  sequence: number,
  totalTokens: number,
  mode: "delta" | "cumulative" = "delta",
  source = "mock",
): AiUsageSample => ({
  scope: "run",
  sequence,
  source,
  mode,
  totalTokens,
});
function makeHost(perms: readonly string[] = ["ai.use"], workspaceId = "ws-1") {
  let state = { principal: { id: "alice" }, workspaceId, revision: "1", permissions: perms, signal: sig() };
  const ls = new Set<() => void>();
  return {
    current: () => state,
    subscribe: (fn: () => void) => (
      ls.add(fn),
      () => {
        ls.delete(fn);
      }
    ),
    update: (p: Partial<typeof state>) => {
      state = { ...state, ...p };
      for (const fn of ls) fn();
    },
  };
}
type RunFn = (id: string, obs: AiRunObserver, s: AbortSignal) => Promise<AiRunResult>;
function makeKernel(
  host: ReturnType<typeof makeHost>,
  policies: readonly AiPolicy[],
  runFn: RunFn,
  observer?: { maxQueue?: number; timeoutMs?: number },
) {
  const tok = aiProvider("mock");
  const drv: AiProvider = {
    driverId: "mock",
    open: (i) =>
      Promise.resolve({
        run: (o, s) => runFn(i.runId, o, s),
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      }),
  };
  const driver: Plugin = {
    manifest: { id: "ai.mock", requires: [], provides: [tok.name] },
    setup: (c) => {
      c.provide(tok, drv);
    },
  };
  const [cA] = [aiFor("consumer-a")];
  return createKernel({
    plugins: [
      createMemoryAiStorage(policies),
      driver,
      createAiPlatform({ host, consumers: ["consumer-a"], driverIds: ["mock"], ...(observer ? { observer } : {}) }),
    ],
    grants: {
      "ai-storage-memory": { read: [], provide: [aiStore.name] },
      "ai.mock": { read: [], provide: [tok.name] },
      "platform.ai": { read: [aiStore.name, tok.name], provide: [cA.name] },
    },
  });
}
const policy: AiPolicy = { workspaceId: "ws-1", enabled: true, profileId: "p1", driverId: "mock", maxTokens: 100 };

const usageMock = async (id: string, obs: { onEvent(e: AiRunEvent): void | Promise<void> }) => {
  const seqs: unknown[] = [
    smp(1, 20, "cumulative"),
    smp(1, 20, "cumulative"),
    smp(2, 55, "cumulative"),
    smp(3, 10, "cumulative"),
    smp(4, -5, "delta"),
    smp(5, 30, "delta", "other"),
    smp(6, 115, "cumulative"),
  ];
  for (const [idx, u] of seqs.entries())
    await obs.onEvent({ runId: id, sequence: idx + 1, kind: "usage", timestamp: ts(), usage: u as AiUsageSample });
  return {
    runId: id,
    outcome: "cancelled" as const,
    reason: "token_budget_exceeded",
    usage: {
      status: "partial" as const,
      totalTokens: 115,
      samples: [smp(1, 20, "cumulative"), smp(2, 55, "cumulative"), smp(6, 115, "cumulative")],
    },
    finalSequence: 7,
  };
};
void test("sequence-aware usage deduplicates replay, rejects reset/negative/foreign source, and tracks overshoot", async () => {
  const host = makeHost();
  const events: AiRunEvent[] = [];
  const k = makeKernel(host, [policy], usageMock);
  await k.start();
  try {
    await k.use(aiFor("consumer-a"), async (ai: Ai) => {
      const s = await ai.open(
        { runId: "u-1", goal: "g", tools: [], principal: rp("u-1"), budget: { maxTokens: 100 } },
        sig(),
      );
      const res = await s.run(
        {
          onEvent: (e) => {
            events.push(e);
          },
        },
        sig(),
      );
      assert.equal(res.usage.status, "partial");
      assert.equal(res.usage.totalTokens, 115);
      assert.equal(res.usage.overshoot, 15);
      assert.equal(res.usage.invalidUpdates, 4);
      assert.equal(events.at(-1)?.kind, res.outcome);
      await assert.rejects(
        () => s.run({ onEvent: () => undefined }, sig()),
        (e: unknown) => e instanceof AiError && e.code === "session_busy",
      );
      await s.close();
    });
  } finally {
    await k.stop();
  }
});

void test("observer failure and backpressure terminate deterministically without blocking cleanup", async () => {
  const host = makeHost();
  const k = makeKernel(
    host,
    [policy],
    async (id, obs) => {
      await obs.onEvent({ runId: id, sequence: 1, kind: "message", timestamp: ts(), text: "hi" });
      await new Promise((r) => setTimeout(r, 30));
      return {
        runId: id,
        outcome: "completed",
        usage: { status: "complete", totalTokens: 5, samples: [smp(1, 5)] },
        finalSequence: 1,
      };
    },
    { maxQueue: 1, timeoutMs: 25 },
  );
  await k.start();
  try {
    await k.use(aiFor("consumer-a"), async (ai: Ai) => {
      const s = await ai.open({ runId: "obs-fail", goal: "g", tools: [], principal: rp("obs-fail") }, sig());
      const res = await s.run(
        {
          onEvent: () => {
            throw new Error("boom");
          },
        },
        sig(),
      );
      assert.equal(res.outcome, "failed");
      assert.equal(res.reason, "observer_error");
      await s.close();
    });
  } finally {
    await k.stop();
  }
});
