import assert from "node:assert/strict";
import { test } from "node:test";
import type { Operations } from "../packages/contracts/operations/src/index.ts";
import type { PlatformEvents } from "../packages/contracts/queue/src/index.ts";
import { subscribeDomain } from "../plugins/interface/web/src/domain-events.ts";
import { createSseResponse } from "../plugins/interface/web/src/ui-sse.ts";

const domainHost = (topic: string, version: string) => ({
  eventWorkspace: () => "workspace",
  eventSubscriptions: [
    {
      owner: "page",
      extension: { slot: "event.subscription", id: topic, eventVersion: version, accessOperation: "run.list" },
    },
  ],
});

function eventBus(topic: string, version: string) {
  let emit: Parameters<PlatformEvents["subscribe"]>[1] | undefined;
  const bus: PlatformEvents = {
    listEvents: () => [{ topic, eventVersion: version, owner: "run", triggerable: false, locales: {} }],
    emit: () => Promise.resolve(),
    stage: () => Promise.resolve(),
    subscribe(spec, handler) {
      assert.equal(spec.workspaceId, "workspace");
      emit = handler;
      return () => {
        emit = undefined;
      };
    },
  };
  const send = (id: string) =>
    emit?.({ id, workspaceId: "workspace", topic, version, payload: id }, new AbortController().signal);
  return { bus, send, subscribed: () => emit !== undefined };
}

function fixture() {
  const topic = "run.changed";
  const version = "1.0.0";
  let allowed = true;
  let invalidate: (() => void) | undefined;
  const { bus, send, subscribed } = eventBus(topic, version);
  const ops: Operations = {
    list: () => [],
    invoke: () => Promise.resolve(null),
    describe: (name) => (allowed ? { name, owner: "run", description: "Read run" } : undefined),
  };
  const domain = subscribeDomain(
    {
      ...domainHost(topic, version),
      eventSource: () => bus,
      subscribeAccess: (fn) => {
        invalidate = fn;
        return () => {
          invalidate = undefined;
        };
      },
    },
    ops,
  );
  assert.ok(domain);
  return {
    domain,
    subscribed,
    send,
    deny: () => {
      allowed = false;
    },
    close: () => invalidate?.(),
    detached: () => !subscribed(),
  };
}

void test("domain SSE subscribes before ready, rechecks access and detaches on workspace change", async () => {
  const { domain, subscribed, send, deny, close, detached } = fixture();
  const stream = createSseResponse(
    new Request("http://localhost/api/ui/events"),
    {
      subscribe: () => () => {},
      readyEvent: () => {
        assert.ok(subscribed());
        return { changed: [], removed: [], revision: 0 };
      },
    },
    {},
    false,
    domain,
  );
  const reader = stream.body?.getReader();
  assert.ok(reader);
  const decode = new TextDecoder();
  assert.match(decode.decode((await reader.read()).value), /event: ready/);
  await send("visible");
  assert.match(decode.decode((await reader.read()).value), /visible/);
  deny();
  await send("hidden");
  close();
  assert.equal((await reader.read()).done, true);
  assert.ok(detached());
});
