import {
  automationRuntime,
  automationStore,
  type AutomationOutcome,
  type AutomationProgress,
  type AutomationRule,
  type AutomationRun,
  type AutomationRuntime,
  type AutomationStore,
} from "@madarch/contract-automation";
import { queue, type Queue, type Delivery } from "@madarch/contract-queue";
import { scopedOperations, type ScopedOperations } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";

type Execute = (
  rule: AutomationRule,
  run: AutomationRun,
  signal: AbortSignal,
  report: (event: AutomationProgress) => Promise<void>,
  scoped: ScopedOperations,
) => Promise<AutomationOutcome>;
type BoundExecute = (
  ...args: Parameters<Execute> extends [...infer Args, ScopedOperations] ? Args : never
) => Promise<AutomationOutcome>;
const topic = "automation.manual";
const now = () => new Date().toISOString();

function delivery(run: AutomationRun): Delivery {
  return {
    channel: "automation",
    subscriptionId: topic,
    retryLimit: 3,
    event: { id: run.runId, workspaceId: run.workspaceId, topic, payload: null },
  };
}

function makeRun(rule: AutomationRule) {
  return {
    runId: crypto.randomUUID(),
    workspaceId: rule.workspaceId,
    name: rule.name,
    ruleId: rule.ruleId,
    ruleRevision: rule.revision,
    principalId: rule.principalId,
    startedAt: now(),
    status: "queued" as const,
  };
}

function finish(store: AutomationStore, run: AutomationRun, status: AutomationOutcome, signal: AbortSignal) {
  return store.finishRun({ ...run, status, finishedAt: now() }, signal);
}

async function executeClaim(
  store: AutomationStore,
  execute: BoundExecute,
  run: AutomationRun,
  signal: AbortSignal,
): Promise<AutomationOutcome> {
  const rule = await store.getRule(run.workspaceId, run.ruleId, signal);
  if (!rule?.enabled || rule.revision !== run.ruleRevision || rule.principalId !== run.principalId) return "skipped";
  try {
    return await execute(rule, run, signal, async (event) => {
      await store.appendProgress(run.workspaceId, run.runId, event, signal);
    });
  } catch {
    return "unknown";
  }
}

function consumer(
  store: AutomationStore,
  execute: BoundExecute,
  active: Map<string, AbortController>,
  lifetime: AbortSignal,
) {
  return async ({ event, subscriptionId }: Delivery, signal: AbortSignal, attempt: number) => {
    if (event.topic !== topic || subscriptionId !== topic) return;
    const { id, workspaceId } = event;
    const run = await store.claimRun(workspaceId, id, signal);
    if (!run) {
      const previous = attempt > 0 ? await store.getRun(workspaceId, id, signal) : undefined;
      if (previous?.status === "running" && !active.has(id)) await finish(store, previous, "unknown", lifetime);
      return;
    }
    const stop = new AbortController();
    active.set(id, stop);
    try {
      const outcome = await executeClaim(store, execute, run, AbortSignal.any([signal, lifetime, stop.signal]));
      await finish(store, run, outcome, lifetime);
    } finally {
      active.delete(id);
    }
  };
}

function runtime(
  store: AutomationStore,
  broker: Queue,
  active: ReadonlyMap<string, AbortController>,
): AutomationRuntime {
  return {
    async start(rule, signal) {
      const run = makeRun(rule);
      const queued = await store.queueRun(run, (tx) => broker.stage(tx, [delivery(run)]), signal);
      if (!queued) throw new Error("Automation rule changed");
      return run;
    },
    async cancel(workspaceId, runId, principalId, signal) {
      const run = await store.getRun(workspaceId, runId, signal);
      if (run?.principalId !== principalId) return false;
      if (await store.cancelQueuedRun(workspaceId, runId, now(), signal)) return true;
      const stop = active.get(runId);
      if (!stop || stop.signal.aborted) return false;
      stop.abort(new Error("Automation cancelled"));
      return true;
    },
  };
}

export function createQueuedAutomation(execute: Execute): Plugin {
  return {
    manifest: {
      id: "automation-runtime",
      requires: [automationStore.name, queue.name, scopedOperations.name],
      provides: [automationRuntime.name],
    },
    setup(ctx) {
      const store = ctx.get(automationStore);
      const broker = ctx.get(queue);
      const scoped = ctx.get(scopedOperations);
      if (!store || !broker || !scoped) throw new Error("Automation services unavailable");
      const active = new Map<string, AbortController>();
      ctx.effect(() =>
        broker.consume(
          "automation",
          consumer(store, (...args) => execute(...args, scoped), active, ctx.signal),
        ),
      );
      ctx.provide(automationRuntime, runtime(store, broker, active));
    },
  };
}
