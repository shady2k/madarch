import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryQueue } from "../plugins/queue/pg-boss/src/index.ts";
import { createEventService } from "../plugins/platform/events/src/index.ts";

void test("the same event is delivered once per subscription, only in its workspace", async () => {
  const { queue, drain } = createMemoryQueue();
  const service = createEventService(queue);
  const seen: string[] = [];
  for (const workspaceId of ["alpha", "beta"]) {
    service.subscribe({ workspaceId, topic: "updated", id: "audit" }, (event) => {
      seen.push(event.workspaceId);
      return Promise.resolve();
    });
  }
  const event = { workspaceId: "alpha", topic: "updated", id: "event-1", payload: { status: "ready" } };
  await service.emit(event);
  await service.emit(event);
  await drain();
  assert.deepEqual(seen, ["alpha"]);
});
