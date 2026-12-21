const CQ = "packages/contracts/queue";
const QB = "plugins/queue/pg-boss";
const EV = "plugins/platform/events";
const AUTO = "plugins/platform/automation";
export const queuePluginSpecs = (API: string, CS: string, CO: string, TO: { typeOnlyInternal: boolean }) =>
  [
    [
      CS,
      "@madarch/contract-storage",
      "storage,Storage,OutboxEntry,StorageTransaction,MigrationChecksumMismatchError",
      API,
      {},
      TO,
    ],
    [
      CQ,
      "@madarch/contract-queue",
      "queue,platformEvents,Queue,Delivery,DeliveryChannel,DeliveryHandler,PlatformEvents,PlatformEvent,Subscription,JsonValue",
      API,
      {},
      TO,
    ],
    [
      QB,
      "@madarch/plugin-pg-boss",
      "createPgBossQueue,createMemoryQueue",
      `${API},${CQ},${CS}`,
      { "pg-boss": "12.38.0" },
    ],
    [EV, "@madarch/plugin-events", "createEventService,createEvents", `${API},${CQ}`, {}],
    [
      AUTO,
      "@madarch/plugin-automation",
      "createAutomation,automation",
      `${API},${CQ},${CO}`,
      { "cron-parser": "5.10.2" },
    ],
    ...automationStorageSpecs(API, CS, CO, TO),
  ] as const;

const automationStorageSpecs = (API: string, CS: string, CO: string, TO: { typeOnlyInternal: boolean }) =>
  [
    [
      "packages/contracts/automation",
      "@madarch/contract-automation",
      "automationStore,automationRuntime,AutomationStore,AutomationRuntime,AutomationRule,AutomationRun,AutomationOutcome,AutomationProgress",
      API,
      {},
      TO,
    ],
    [
      "plugins/platform/automation-operations",
      "@madarch/plugin-automation-operations",
      "automationOperations,createAutomationOperations,createAutomationRunOperations",
      `${API},${CO},packages/contracts/automation`,
      { "cron-parser": "5.10.2" },
    ],
    [
      "plugins/platform/automation-runtime",
      "@madarch/plugin-automation-runtime",
      "createQueuedAutomation",
      `${API},${CQ},${CO},packages/contracts/automation`,
      {},
    ],
    [
      "plugins/storage/automation",
      "@madarch/plugin-automation-storage",
      "createPostgresAutomationStorage",
      `${API},${CS},packages/contracts/automation`,
      {},
    ],
  ] as const;
