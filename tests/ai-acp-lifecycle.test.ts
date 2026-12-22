import assert from "node:assert/strict";
import { test } from "node:test";
import { defer, mkPrincipal, sig, withAcp } from "./ai-acp-helpers.ts";

const lateUsageBehavior = async ({ notify, signal }: Parameters<Parameters<typeof withAcp>[0]>[0]) => {
  await notify({
    sessionUpdate: "usage_update",
    used: 5,
    size: 100,
    _meta: { madarchUsage: { scope: "run", sequence: 1, source: "acp", mode: "delta", totalTokens: 6 } },
  });
  await new Promise<void>((resolve) => {
    let fired = false;
    const done = () => {
      if (fired) return;
      fired = true;
      clearTimeout(t);
      void notify({
        sessionUpdate: "usage_update",
        used: 9,
        size: 100,
        _meta: { madarchUsage: { scope: "run", sequence: 2, source: "acp", mode: "delta", totalTokens: 5 } },
      })
        .catch(() => undefined)
        .finally(resolve);
    };
    const t = setTimeout(done, 120);
    signal.addEventListener("abort", done, { once: true });
  });
  return { stopReason: "cancelled" };
};
void test("late usage emitted during graceful cancel is preserved without zeroing", async () => {
  await withAcp(lateUsageBehavior, { ignoreGrace: true }, async (ai, mock) => {
    const s = await ai.open({ runId: "late-1", goal: "g", tools: [], principal: mkPrincipal("late-1") }, sig());
    const runP = s.run({ onEvent: () => undefined }, sig());
    await new Promise((r) => setTimeout(r, 30));
    await s.cancel("stop");
    const res = await runP;
    assert.deepEqual([res.outcome, res.usage.totalTokens, mock.children[0]?.exited()], ["cancelled", 11, true]);
    await s.close();
  });
});

void test("close during run settles as cancelled and reaps child", async () => {
  await withAcp(
    async () => new Promise(() => undefined),
    {},
    async (ai, mock) => {
      const s = await ai.open({ runId: "close-1", goal: "g", tools: [], principal: mkPrincipal("close-1") }, sig());
      const runP = s.run({ onEvent: () => undefined }, sig());
      await new Promise((r) => setTimeout(r, 20));
      await s.close();
      const res = await runP;
      assert.deepEqual([res.outcome, mock.children[0]?.exited()], ["cancelled", true]);
    },
  );
});

void test("startup abort cancels run before dispatch", async () => {
  await withAcp(
    () => Promise.resolve({ stopReason: "end_turn" }),
    {},
    async (ai, mock) => {
      const ac = new AbortController();
      const s = await ai.open(
        { runId: "start-abort", goal: "g", tools: [], principal: mkPrincipal("start-abort") },
        sig(),
      );
      ac.abort();
      const res = await s.run({ onEvent: () => undefined }, ac.signal);
      assert.deepEqual([res.outcome, mock.seenPrompts.length], ["cancelled", 0]);
      await s.close();
    },
  );
});

void test("unexpected child exit settles as transport_error and handler throw settles as protocol_error", async () => {
  const started = defer();
  await withAcp(
    async () => {
      started.resolve();
      return new Promise(() => undefined);
    },
    {},
    async (ai, mock) => {
      const s = await ai.open({ runId: "crash-1", goal: "g", tools: [], principal: mkPrincipal("crash-1") }, sig());
      const runP = s.run({ onEvent: () => undefined }, sig());
      await started.promise;
      mock.children[0]?.forceExit(1);
      const res = await runP;
      assert.deepEqual([res.outcome, res.reason], ["failed", "transport_error"]);
      await s.close();
    },
  );
  await withAcp(
    () => Promise.reject(new Error("boom")),
    {},
    async (ai) => {
      const s = await ai.open({ runId: "exit-1", goal: "g", tools: [], principal: mkPrincipal("exit-1") }, sig());
      const res = await s.run({ onEvent: () => undefined }, sig());
      assert.deepEqual([res.outcome, res.reason], ["failed", "protocol_error"]);
      await s.close();
    },
  );
});
