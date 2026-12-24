import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { platformEvents, queue, type Delivery } from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { createEvents } from "../../plugins/platform/events/src/index.ts";
import { PG_URL } from "./pg-helpers.ts";
const fixtureEventCapability = {
  name: "queue.fixture",
  version: "1.0.0",
  extensions: [
    {
      slot: "event",
      id: "change",
      triggerable: true,
      locales: { en: { title: "Change" }, ru: { title: "Изменение" } },
    },
  ],
} as const;
const fixtureEventsPlugin = {
  manifest: { id: "queue-fixture", version: "0.1.0", requires: [], provides: [fixtureEventCapability] },
  setup() {},
};
export const fixture = (): Delivery => ({
  event: { id: crypto.randomUUID(), topic: "change", workspaceId: "alpha", payload: null },
  channel: "events",
  subscriptionId: "consumer",
});
export const kernelFor = (worker: boolean, events = false, url = PG_URL) => {
  const holder: { kernel?: ReturnType<typeof createKernel> } = {};
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: url, max: 1 }),
      ...(worker ? [createPgBossQueue()] : []),
      ...(events ? [fixtureEventsPlugin, createEvents({ eventRegistry: () => holder.kernel?.events() ?? [] })] : []),
    ],
    grants: {
      postgres: { read: [], provide: [storage] },
      "queue-fixture": { read: [], provide: [fixtureEventCapability] },
      events: { read: [queue], provide: [platformEvents] },
      "pg-boss": { read: [storage], provide: [queue] },
    },
  });
  holder.kernel = kernel;
  return kernel;
};
