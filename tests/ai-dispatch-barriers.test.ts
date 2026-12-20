import assert from "node:assert/strict";
import { test } from "node:test";
import { AiError, type AiProvider, type AiStore } from "../packages/contracts/ai/src/index.ts";
import { openManagedSession } from "../plugins/platform/ai/src/open.ts";

function stubDependencies(
  counts: { open: number; turn: number; load: number; released: number },
  stage: string,
  barrier: () => Promise<undefined>,
) {
  const driver: AiProvider = {
    driverId: "mock",
    open() {
      counts.open++;
      return Promise.resolve({
        turn: () => {
          counts.turn++;
          return Promise.reject(new Error("unexpected turn"));
        },
        close: () => Promise.resolve(undefined),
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
    settle({ usage }) {
      assert.deepEqual(usage, { kind: "reported", totalTokens: 0 });
      counts.released++;
      return Promise.resolve(undefined);
    },
  };
  return [driver, store] as const;
}
function fixture(stage: "load" | "reserve") {
  const held = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<undefined>();
  const barrier = () => (entered.resolve(undefined), held.promise);
  const counts = { open: 0, turn: 0, load: 0, released: 0 };
  const original = new AbortController();
  const access = {
    workspaceId: "ws",
    principal: { id: "alice" },
    revision: "1",
    permissions: ["ai.use"],
    signal: original.signal,
  };
  const [driver, store] = stubDependencies(counts, stage, barrier);
  const lifecycle = new AbortController().signal;
  const host = { current: () => access, subscribe: () => () => {} };
  const open = () =>
    openManagedSession(
      { host, store, providers: new Map([["mock", driver]]), lifecycle },
      "test",
      { requestId: "r", instructions: "i", tools: [] },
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
      const pending = stage === "load" ? start : start.then((s) => s.turn({ kind: "text", text: "x" }, f.lifecycle));
      await f.entered;
      if (change === "workspace") f.access.workspaceId = "other";
      if (change === "permission") f.access.permissions = [];
      if (change === "host signal") {
        f.access.signal = f.lifecycle;
        f.original.abort();
      }
      f.release();
      await assert.rejects(pending, (e: unknown) => e instanceof AiError && e.code === "access_revoked");
      assert.deepEqual(f.counts, {
        open: Number(stage === "reserve"),
        turn: 0,
        load: 1,
        released: Number(stage === "reserve"),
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
