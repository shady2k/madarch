import assert from "node:assert/strict";
import { test } from "node:test";
import { AiError, type AiProvider, type AiStore } from "../packages/contracts/ai/src/index.ts";
import { openManagedSession } from "../plugins/platform/ai/src/open.ts";

function stubDeps(
  counts: { open: number; run: number; load: number; settled: number },
  stage: string,
  barrier: () => Promise<undefined>,
) {
  const driver: AiProvider = {
    driverId: "mock",
    open() {
      counts.open++;
      return Promise.resolve({
        run: () => {
          counts.run++;
          return Promise.reject(new Error("unexpected run"));
        },
        cancel: () => Promise.resolve(),
        close: () => Promise.resolve(),
      });
    },
  };
  const store: AiStore = {
    async loadPolicy() {
      counts.load++;
      if (stage === "load") await barrier();
      return { workspaceId: "ws", enabled: true, driverId: "mock", profileId: "mock" };
    },
    async reserve() {
      if (stage === "reserve") await barrier();
      return { outcome: "reserved", remainingTokens: 0 };
    },
    settle() {
      counts.settled++;
      return Promise.resolve();
    },
  };
  return [driver, store] as const;
}

const TEST_RP = {
  runId: "r",
  workspaceId: "ws",
  automationId: "auto",
  principalId: "alice",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  allowedOperations: [] as string[],
  writeOperations: [] as string[],
};
const mkAccess = (signal: AbortSignal) => ({
  workspaceId: "ws",
  principal: { id: "alice" },
  revision: "1",
  permissions: ["ai.use"],
  signal,
});
function fixture(stage: "load" | "reserve") {
  const held = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<undefined>();
  const counts = { open: 0, run: 0, load: 0, settled: 0 };
  const original = new AbortController();
  const access = mkAccess(original.signal);
  const [driver, store] = stubDeps(counts, stage, () => {
    entered.resolve(undefined);
    return held.promise;
  });
  const lifecycle = new AbortController().signal;
  const host = { current: () => access, subscribe: () => () => undefined };
  const open = () =>
    openManagedSession(
      { host, store, providers: new Map([["mock", driver]]), lifecycle },
      "test",
      {
        runId: "r",
        goal: "g",
        tools: [],
        principal: TEST_RP,
      },
      lifecycle,
    );
  return {
    open,
    entered: entered.promise,
    release: () => {
      held.resolve(undefined);
    },
    counts,
    access,
    original,
    lifecycle,
  };
}

for (const stage of ["load", "reserve"] as const) {
  for (const change of ["workspace", "permission", "host signal"] as const) {
    void test(`no dispatch after ${change} changes during ${stage}`, async () => {
      const f = fixture(stage);
      const start = f.open();
      const pending = stage === "load" ? start : start.then((s) => s.run({ onEvent: () => undefined }, f.lifecycle));
      await f.entered;
      if (change === "workspace") f.access.workspaceId = "other";
      if (change === "permission") f.access.permissions = [];
      if (change === "host signal") {
        f.access.signal = f.lifecycle;
        f.original.abort();
      }
      f.release();
      if (stage === "load") {
        await assert.rejects(pending, (e: unknown) => e instanceof AiError && e.code === "access_revoked");
      } else {
        const res = await pending;
        assert.equal((res as { outcome: string }).outcome, "cancelled");
        assert.equal((res as { reason?: string }).reason, "access_revoked");
      }
      assert.deepEqual(f.counts, {
        open: Number(stage === "reserve"),
        run: 0,
        load: 1,
        settled: Number(stage === "reserve"),
      });
      if (stage === "reserve") await (await start).close();
    });
  }
}

void test("already-aborted host access does not query policy", async () => {
  const f = fixture("load");
  f.original.abort();
  await assert.rejects(f.open, (e: unknown) => e instanceof AiError && e.code === "access_revoked");
  assert.equal(f.counts.load, 0);
});
