import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiUpdateEvent } from "../plugins/interface/web/src/build-prebuilt.ts";
import { createUiEventsResponse } from "../plugins/interface/web/src/workspace-loader.ts";

const emptyEv: UiUpdateEvent = { revision: 0, changed: [], removed: [] };
const req = (signal?: AbortSignal) => new Request("http://127.0.0.1/api/ui/events", signal ? { signal } : undefined);
const deferred = () => {
  let resolve!: () => void;
  return { promise: new Promise<void>((r) => (resolve = r)), resolve };
};

const spyRemove = (ac: AbortController) => {
  const box = { count: 0 };
  const orig = ac.signal.removeEventListener.bind(ac.signal);
  ac.signal.removeEventListener = (...args: Parameters<AbortSignal["removeEventListener"]>) => {
    box.count += 1;
    orig(...args);
  };
  return box;
};

void test("SSE closes pre-aborted stream without preparing or subscribing", async () => {
  let touched = false;
  const pre = new AbortController();
  pre.abort();
  const res = createUiEventsResponse(
    req(pre.signal),
    {
      prepare: () => {
        touched = true;
        return Promise.resolve([]);
      },
      readyEvent: () => {
        touched = true;
        return emptyEv;
      },
      subscribe: () => {
        touched = true;
        return () => undefined;
      },
    },
    {},
  );
  assert.equal((await res.body?.getReader().read())?.done, true);
  assert.equal(touched, false);
});

void test("SSE installs its subscription before taking the ready snapshot", async () => {
  let subscribed = false;
  const res = createUiEventsResponse(
    req(),
    {
      readyEvent: () => {
        assert.equal(subscribed, true);
        return emptyEv;
      },
      subscribe: () => {
        subscribed = true;
        return () => {
          subscribed = false;
        };
      },
    },
    {},
  );
  const reader = res.body?.getReader();
  assert.ok(reader);
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: ready/);
  await reader.cancel();
  assert.equal(subscribed, false);
});

void test("SSE cancel after subscribe unsubscribes and removes abort listener", async () => {
  const ac = new AbortController();
  const rem = spyRemove(ac);
  let unsubbed = 0;
  const res = createUiEventsResponse(
    req(ac.signal),
    {
      readyEvent: () => emptyEv,
      subscribe: () => () => {
        unsubbed += 1;
      },
    },
    {},
  );
  const reader = res.body?.getReader();
  assert.ok(reader);
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: ready/);
  await reader.cancel();
  assert.deepEqual([unsubbed, rem.count], [1, 1]);
});

for (const mode of ["cancel", "abort"] as const) {
  void test(`SSE ${mode} during prepare removes abort listener and prevents late subscribe`, async () => {
    const ac = new AbortController();
    const rem = spyRemove(ac);
    const gate = deferred();
    let subscribed = false;
    const res = createUiEventsResponse(
      req(ac.signal),
      {
        prepare: () => gate.promise.then(() => []),
        readyEvent: () => emptyEv,
        subscribe: () => {
          subscribed = true;
          return () => undefined;
        },
      },
      {},
    );
    const reader = res.body?.getReader();
    assert.ok(reader);
    if (mode === "cancel") await reader.cancel();
    else {
      ac.abort();
      assert.equal((await reader.read()).done, true);
    }
    assert.equal(rem.count, 1);
    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(subscribed, false);
  });
}
