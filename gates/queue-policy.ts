const CA = "packages/contracts/audit";
const CQ = "packages/contracts/queue";
const QB = "plugins/queue/pg-boss";
const EV = "plugins/platform/events";
export const queuePluginSpecs = (API: string, CS: string, CO: string, TO: { typeOnlyInternal: boolean }) =>
  [
    ...storageSpecs(API, CS, TO),
    [
      CQ,
      "@madarch/contract-queue",
      "queue,platformEvents,Queue,Delivery,DeliveryChannel,DeliveryHandler,PlatformEvents,PlatformEvent,Subscription,JsonValue,ManifestEvent,manifestEvents,visibleEvents,scopedService,bindEventConsumer,parseCapabilityVersions",
      `${API},${CA}`,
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
    [EV, "@madarch/plugin-events", "createEvents", `${API},${CQ},packages/contracts/event-log`, {}],
    ...automationStorageSpecs(API, CS, CO, TO),
    [
      "plugins/storage/graph",
      "@madarch/plugin-graph-storage",
      "createPostgresGraphStorage",
      `${API},${CS},packages/contracts/graph,packages/contracts/queue`,
      {},
    ],
  ] as const;

const storageSpecs = (API: string, CS: string, TO: { typeOnlyInternal: boolean }) =>
  [
    [
      CS,
      "@madarch/contract-storage",
      "storage,Storage,OutboxEntry,StorageTransaction,MigrationChecksumMismatchError",
      `${API},packages/contracts/event-log`,
      {},
      TO,
    ],
    [
      "packages/contracts/event-log",
      "@madarch/contract-event-log",
      "eventLog,EventLogEntry,EventLogListener,eventLogAppended,localizedEvent,errorEventResults,eventDefinitions,eventOperationCodes,eventPayload,eventResultCodes,isEventError,legacyReceiptSummary,projectEventPresentation,EventOperationCode,EventPresentation,EventResultCode",
      `${API},${CA}`,
      {},
      TO,
    ],
    [
      "plugins/storage/postgres",
      "@madarch/plugin-postgres",
      "createPostgres,storageGrant",
      `${API},${CS},packages/contracts/event-log,${CA}`,
      { pg: "8.23.1" },
    ],
    [
      "plugins/storage/operation-receipts",
      "@madarch/plugin-operation-receipts",
      "createPostgresOperationReceipts",
      `${API},packages/contracts/event-log,packages/contracts/operation-receipt`,
      {},
    ],
  ] as const;

const automationStorageSpecs = (API: string, CS: string, CO: string, TO: { typeOnlyInternal: boolean }) =>
  [
    [
      "packages/contracts/automation",
      "@madarch/contract-automation",
      "automationStore,automationRuntime,AutomationStore,AutomationRuntime,AutomationRule,AutomationWorkflow,AutomationRun,AutomationOutcome,AutomationProgress",
      `${API},${CA}`,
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
      "plugins/platform/automation",
      "@madarch/plugin-automation-runtime",
      "createQueuedAutomation",
      `${API},${CQ},${CO},packages/contracts/automation,${CA}`,
      { "cron-parser": "5.10.2" },
    ],
    [
      "plugins/storage/automation",
      "@madarch/plugin-automation-storage",
      "createPostgresAutomationStorage",
      `${API},${CS},${CQ},packages/contracts/automation,packages/contracts/event-log`,
      {},
    ],
  ] as const;
