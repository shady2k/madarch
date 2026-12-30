import { automationRuntime, automationStore, type AutomationRuntime } from "@madarch/contract-automation";
import { queue } from "@madarch/contract-queue";
import { scopedOperations, type ScopedOperations } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { startWorker, type Execute, type TranslateEvent } from "./worker.ts";
import { enqueueRun, type Broker } from "./triggers.ts";

type EligibilityFactory = (scoped: ScopedOperations) => NonNullable<Broker["translationEligible"]>;
const setupEligibility = (scoped?: ScopedOperations, factory?: EligibilityFactory) =>
  scoped ? factory?.(scoped) : undefined;

export function createQueuedAutomation(
  execute?: Execute,
  translate?: TranslateEvent,
  workspaceEnabled?: (id: string) => boolean,
  eventAvailable?: (topic: string, workspaceId?: string) => boolean,
  translationLanguages?: Broker["translationLanguages"],
  eligible?: EligibilityFactory,
): Plugin {
  const needsWorker = Boolean(execute || translate);
  return {
    manifest: {
      version: "0.1.0",
      id: "automation-runtime",
      requires: [automationStore, queue, ...(needsWorker ? [scopedOperations] : [])],
      provides: [automationRuntime],
    },
    setup(ctx) {
      const [store, queueService] = [ctx.get(automationStore), ctx.get(queue)];
      if (!store || !queueService) throw new Error("Automation services unavailable");
      const scoped = needsWorker ? ctx.get(scopedOperations) : undefined;
      const broker = {
        store,
        queue: queueService,
        translations: Boolean(translate),
        workspaceEnabled,
        eventAvailable,
        translationLanguages,
        translationEligible: setupEligibility(scoped, eligible),
        safeFor: scoped?.safeArgsFor?.bind(scoped),
      };

      if (needsWorker) {
        if (!scoped) throw new Error("Scoped operations unavailable");
        startWorker(ctx, broker, execute, scoped, translate);
      }
      ctx.provide(automationRuntime, runtimeFor(broker));
    },
  };
}

function runtimeFor(broker: Broker): AutomationRuntime {
  const { store, workspaceEnabled } = broker;
  return {
    async start(rule, signal, dispatch, initiator, safeParams) {
      if (workspaceEnabled?.(rule.workspaceId) === false) throw new Error("Automation is disabled");
      const run = await enqueueRun(broker, rule, signal, undefined, dispatch, initiator, safeParams);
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
}
