import { createKernel } from "../../packages/kernel/src/bootstrap.ts";
import { platformEvents, queue, type Delivery, type PlatformEvents } from "../../packages/contracts/queue/src/index.ts";
import { storage } from "../../packages/contracts/storage/src/index.ts";
import { eventLog, eventLogAppended } from "../../packages/contracts/event-log/src/index.ts";
import { createPostgres } from "../../plugins/storage/postgres/src/index.ts";
import { createPgBossQueue } from "../../plugins/queue/pg-boss/src/index.ts";
import { createEvents } from "../../plugins/platform/events/src/index.ts";
import { createContractValidator } from "../../plugins/platform/contract-validator/src/index.ts";
import { PG_URL } from "./pg-helpers.ts";
import type { Plugin, ServiceToken } from "../../packages/plugin-api/src/index.ts";
export const publisher: ServiceToken<Pick<PlatformEvents, "emit" | "stage">> = {
  name: "queue.fixture",
  version: "1.0.0",
};
const fixtureEventCapability = {
  ...publisher,
  extensions: [
    {
      slot: "event",
      id: "change",
      triggerable: true,
      locales: { en: { title: "Change" }, ru: { title: "Изменение" } },
    },
  ],
} as const;
const eventsRead = { ...platformEvents, extensions: [{ slot: "event.subscription", id: "change" }] };
function eventPlugins(subscribe: (events: Pick<PlatformEvents, "subscribe">) => void): Plugin[] {
  return [
    {
      manifest: {
        id: "queue-fixture",
        version: "0.1.0",
        requires: [platformEvents],
        provides: [fixtureEventCapability],
      },
      setup(ctx) {
        const events = ctx.get(platformEvents);
        if (!events) throw new Error("Missing fixture events");
        ctx.provide(publisher, {
          emit: (event, signal) => events.emit(event, signal),
          stage: (tx, event) => events.stage(tx, event),
        });
      },
    },
    {
      manifest: { id: "queue-listener", version: "0.1.0", requires: [eventsRead], provides: [] },
      setup(ctx) {
        const events = ctx.get(platformEvents);
        if (!events) throw new Error("Missing fixture events");
        subscribe(events);
      },
    },
  ];
}
export const fixture = (): Delivery => ({
  event: { id: crypto.randomUUID(), topic: "change", workspaceId: "alpha", payload: null },
  channel: "events",
  subscriptionId: "consumer",
});
export const kernelFor = (worker: boolean, subscribe?: Parameters<typeof eventPlugins>[0], url = PG_URL) => {
  const holder: { kernel?: ReturnType<typeof createKernel> } = {};
  const kernel = createKernel({
    plugins: [
      createPostgres({ connectionString: url, max: 1 }),
      ...(worker ? [createPgBossQueue()] : []),
      ...(subscribe
        ? [
            createEvents({
              eventRegistry: () => holder.kernel?.events() ?? [],
              compile: createContractValidator().compile,
            }),
            ...eventPlugins(subscribe),
          ]
        : []),
    ],
    grants: {
      postgres: { read: [], provide: [storage] },
      "queue-listener": { read: [platformEvents] },
      "queue-fixture": { read: [platformEvents], provide: [fixtureEventCapability] },
      events: {
        read: [queue, eventLog],
        provide: [{ ...platformEvents, extensions: [eventLogAppended] }],
      },
      "pg-boss": { read: [storage], provide: [queue] },
    },
  });
  holder.kernel = kernel;
  return kernel;
};
