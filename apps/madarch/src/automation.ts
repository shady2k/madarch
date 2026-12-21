import { automationRuntime, automationStore } from "@madarch/contract-automation";
import {
  createAutomationOperations,
  createAutomationRunOperations,
  automationOperations,
} from "@madarch/plugin-automation-operations";
import { createQueuedAutomation } from "@madarch/plugin-automation-runtime";
import { createPostgresAutomationStorage } from "@madarch/plugin-automation-storage";
import { createPgBossQueue } from "@madarch/plugin-pg-boss";
import type { Host } from "./host.ts";

const unavailableScopedExecution: Parameters<typeof createQueuedAutomation>[0] = async (
  _rule,
  run,
  _signal,
  report,
) => {
  await report({
    sequence: 0,
    at: run.startedAt,
    kind: "progress",
    value: { reason: "scoped_execution_unavailable" },
  });
  return "denied";
};

export function automationWiring(host: Host, enabled: boolean) {
  if (!enabled) return { plugins: [], providers: [], grants: {}, opReads: [] as string[] };
  return {
    plugins: [
      createPostgresAutomationStorage(),
      createPgBossQueue(),
      createAutomationOperations((context) => {
        const access = host.current();
        if (
          access.principal.id !== context.principal.id ||
          access.workspaceId !== context.workspaceId ||
          access.revision !== context.revision
        )
          throw new Error("Automation authority changed");
        return access.permissions;
      }),
      createQueuedAutomation(unavailableScopedExecution),
      createAutomationRunOperations(),
    ],
    providers: [{ token: automationOperations, owner: "automation-operations", prefix: "automation" }],
    grants: {
      "automation-storage-postgres": { read: ["storage"], provide: [automationStore.name] },
      "automation-operations": { read: [automationStore.name], provide: [automationOperations.name] },
      "pg-boss": { read: ["storage"], provide: ["queue"] },
      "automation-runtime": { read: [automationStore.name, "queue"], provide: [automationRuntime.name] },
      "automation-run-operations": {
        read: ["operations.registry", automationStore.name, automationRuntime.name],
        provide: [],
      },
    },
    opReads: [automationOperations.name],
  };
}
