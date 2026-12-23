import { automationRuntime, automationStore, type AutomationRuntime } from "@madarch/contract-automation";
import { queue } from "@madarch/contract-queue";
import { scopedOperations } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { startWorker, type Execute, type TranslateEvent } from "./worker.ts";
import { enqueueRun } from "./triggers.ts";

export function createQueuedAutomation(
  execute?: Execute,
  translate?: TranslateEvent,
  workspaceEnabled?: (id: string) => boolean,
): Plugin {
  const needsWorker = Boolean(execute || translate);
  return {
    manifest: {
      id: "automation-runtime",
      requires: [automationStore.name, queue.name, ...(needsWorker ? [scopedOperations.name] : [])],
      provides: [automationRuntime.name],
    },
    setup(ctx) {
      const store = ctx.get(automationStore);
      const queueService = ctx.get(queue);
      if (!store || !queueService) throw new Error("Automation services unavailable");
      const broker = { store, queue: queueService, translations: Boolean(translate), workspaceEnabled };
      if (needsWorker) {
        const scoped = ctx.get(scopedOperations);
        if (!scoped) throw new Error("Scoped operations unavailable");
        startWorker(ctx, broker, execute, scoped, translate);
      }
      const runtime: AutomationRuntime = {
        async start(rule, signal, dispatch) {
          if (workspaceEnabled?.(rule.workspaceId) === false) throw new Error("Automation is disabled");
          const run = await enqueueRun(broker, rule, signal, undefined, dispatch);
          if (!run) throw new Error("Automation rule changed");
          return run;
        },
        async cancel(workspaceId, runId, principalId, signal) {
          const run = await store.getRun(workspaceId, runId, signal);
          if (run?.principalId !== principalId) return false;
          if (await store.cancelQueuedRun(workspaceId, runId, new Date().toISOString(), signal)) return true;
          return store.cancelRunningRun(workspaceId, runId, signal);
        },
      };
      ctx.provide(automationRuntime, runtime);
    },
  };
}
