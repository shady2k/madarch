import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { platformEvents, queue, type Delivery } from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { createEvents } from "../../plugins/platform/events/src/index.ts";
import { PG_URL } from "./pg-helpers.ts";
export const fixture = (): Delivery => ({
  event: { id: crypto.randomUUID(), topic: "change", workspaceId: "alpha", payload: null },
  channel: "events",
  subscriptionId: "consumer",
});
export const kernelFor = (worker: boolean, events = false, url = PG_URL) =>
  createKernel({
    plugins: [
      createPostgres({ connectionString: url, max: 1 }),
      ...(worker ? [createPgBossQueue()] : []),
      ...(events ? [createEvents()] : []),
    ],
    grants: {
      postgres: { read: [], provide: [storage.name] },
      events: { read: [queue.name], provide: [platformEvents.name] },
      "pg-boss": { read: [storage.name], provide: [queue.name] },
    },
  });
