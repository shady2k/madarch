import type {
  AutomationOutcome,
  AutomationProgress,
  AutomationRule,
  AutomationRun,
} from "@madarch/contract-automation";
import type { Delivery } from "@madarch/contract-queue";
import type { ScopedOperations } from "@madarch/contract-operations";
import type { PluginContext } from "@madarch/plugin-api";
import {
  CRON,
  DISPATCH,
  RUN,
  TRANSLATION_RUN,
  dispatchTrigger,
  inputFor,
  nextOccurrence,
  type Broker,
} from "./triggers.ts";

type Result = {
  readonly error?: string;
  readonly summary?: { readonly records: number; readonly errors: number };
  readonly status: AutomationOutcome;
};
export type ExecutionOutcome = AutomationOutcome | Result;
export type Execute = (
  rule: AutomationRule,
  run: AutomationRun,
  signal: AbortSignal,
  report: (event: Omit<AutomationProgress, "sequence">) => Promise<void>,
  scoped: ScopedOperations,
) => Promise<ExecutionOutcome>;
export type TranslateEvent = (
  event: Delivery["event"],
  signal: AbortSignal,
  scoped: ScopedOperations,
) => Promise<AutomationOutcome>;
type Worker = {
  broker: Broker;
  execute: Execute | undefined;
  translate: TranslateEvent | undefined;
  scoped: ScopedOperations;
  context: PluginContext;
};

function monitor(
  context: PluginContext,
  work: () => Promise<void>,
  interval: number,
  onError: (error: unknown) => void,
) {
  let stop = false;
  let timer: ReturnType<typeof setTimeout>;
  let pending: Promise<void>;
  const tick = () => {
    pending = work()
      .catch(onError)
      .finally(() => {
        if (!stop && !context.signal.aborted) timer = setTimeout(tick, interval);
      });
  };
  tick();
  return async () => {
    stop = true;
    clearTimeout(timer);
    await pending;
  };
}

const validRule = (rule: AutomationRule | undefined, run: AutomationRun): rule is AutomationRule =>
  rule?.enabled === true && rule.revision === run.ruleRevision && rule.principalId === run.principalId;
function ruleForRun(broker: Broker, run: AutomationRun, signal: AbortSignal) {
  if (broker.workspaceEnabled?.(run.workspaceId) === false) return undefined;
  return broker.store.getRule(run.workspaceId, run.ruleId, signal);
}
const eventAllowed = (broker: Broker, run: AutomationRun, workspaceId: string): boolean =>
  run.trigger?.kind !== "event" || !broker.eventAvailable || broker.eventAvailable(run.trigger.topic, workspaceId);
const errorMessage = (error: unknown): string | undefined => {
  const message = error instanceof Error ? error.message.trim() : typeof error === "string" ? error.trim() : "";
  return message || undefined;
};
const normalizeOutcome = (outcome: ExecutionOutcome): Result =>
  typeof outcome === "string" ? { status: outcome } : outcome;
const catchOutcome = (error: unknown, stop: AbortController): Result => {
  if (stop.signal.aborted) return { status: "cancelled" };
  const message = errorMessage(error);
  return message ? { status: "failed", error: message } : { status: "failed" };
};
async function executeClaim(
  w: Worker,
  run: AutomationRun,
  job: Delivery,
  signal: AbortSignal,
  stop: AbortController,
): Promise<Result> {
  const execute = w.execute;
  if (!execute) return { status: "skipped" };
  const { store } = w.broker;
  const { workspaceId, runId } = run;
  const life = w.context.signal;
  let sequence = 0;
  try {
    const rule = await ruleForRun(w.broker, run, signal);
    if (!validRule(rule, run) || !eventAllowed(w.broker, run, workspaceId)) return { status: "skipped" };
    if ((await store.getRun(workspaceId, runId, signal))?.cancelRequested) return { status: "cancelled" };
    const input = inputFor(rule, job);
    return normalizeOutcome(
      await execute(
        { ...rule, input },
        run,
        signal,
        async (event) => {
          if (!(await store.appendProgress(workspaceId, runId, { ...event, sequence: sequence++ }, life)))
            throw new Error("Automation progress was not persisted");
        },
        w.scoped,
      ),
    );
  } catch (error) {
    return catchOutcome(error, stop);
  }
}

function finish({ broker, context }: Worker, run: AutomationRun, outcome: ExecutionOutcome) {
  const { status, error, summary } = normalizeOutcome(outcome);
  return broker.store.finishRun(
    {
      ...run,
      status,
      ...(error !== undefined ? { error } : {}),
      ...(summary !== undefined ? { summary } : {}),
      finishedAt: new Date().toISOString(),
    },
    context.signal,
  );
}

async function consumeTranslation(w: Worker, job: Delivery, signal: AbortSignal): Promise<void> {
  if (!w.translate) return;
  const sourceTopic = job.event.sourceTopic;
  if (w.broker.eventAvailable && (!sourceTopic || !w.broker.eventAvailable(sourceTopic, job.event.workspaceId))) return;
  const result = await w.translate(job.event, AbortSignal.any([signal, w.context.signal]), w.scoped);
  if (sourceTopic === "graph.batch.committed" && ["failed", "partial", "unknown"].includes(result)) {
    throw new Error(`Batch translation must retry: ${result}`);
  }
}

async function consumeRun(w: Worker, job: Delivery, signal: AbortSignal, attempt: number): Promise<void> {
  const { id, workspaceId } = job.event;
  const { store } = w.broker;
  const run = await store.claimRun(workspaceId, id, signal);
  if (!run) {
    const previous = attempt > 0 ? await store.getRun(workspaceId, id, signal) : undefined;
    if (previous?.status === "running") await finish(w, previous, previous.cancelRequested ? "cancelled" : "unknown");
    return;
  }
  const stop = new AbortController();
  const combined = AbortSignal.any([signal, w.context.signal, stop.signal]);
  const cleanup = monitor(
    w.context,
    async () => {
      if ((await store.getRun(workspaceId, id, combined))?.cancelRequested) stop.abort();
    },
    250,
    () => undefined,
  );
  try {
    const status = await executeClaim(w, run, job, combined, stop);
    await finish(w, run, status);
  } finally {
    stop.abort();
    await cleanup();
  }
}

async function consume(w: Worker, job: Delivery, signal: AbortSignal, attempt: number) {
  if (job.subscriptionId === TRANSLATION_RUN && job.event.topic === TRANSLATION_RUN)
    return consumeTranslation(w, job, signal);
  if ((job.subscriptionId !== RUN && job.subscriptionId !== DISPATCH) || job.event.topic !== RUN) {
    if (w.broker.workspaceEnabled?.(job.event.workspaceId) !== false) return dispatchTrigger(w.broker, job, signal);
    return;
  }
  return consumeRun(w, job, signal, attempt);
}

function discover(broker: Broker, signal: AbortSignal) {
  let known = new Set<string>();
  return async () => {
    const rules = (await broker.store.schedules("", signal)).filter(
      (rule) => broker.workspaceEnabled?.(rule.workspaceId) !== false,
    );
    const jobs = rules.flatMap((rule) => nextOccurrence(rule, rule.savedAt) ?? []);
    const fresh = jobs.filter(({ event }) => !known.has(JSON.stringify([event.workspaceId, event.id])));
    if (fresh.length) await broker.queue.enqueue(fresh, signal);
    known = new Set(jobs.map(({ event }) => JSON.stringify([event.workspaceId, event.id])));
  };
}

export function startWorker(
  context: PluginContext,
  broker: Broker,
  execute: Execute | undefined,
  scoped: ScopedOperations,
  translate?: TranslateEvent,
) {
  const w = { broker, execute, translate, scoped, context };
  context.effect(() => broker.queue.consume("automation", (job, signal, attempt) => consume(w, job, signal, attempt)));
  context.effect(() =>
    monitor(context, discover(broker, context.signal), 1000, () => {
      context.log.log("Automation schedule discovery will retry", { topic: CRON });
    }),
  );
}
