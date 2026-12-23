import type { AutomationRule, AutomationStore } from "@madarch/contract-automation";
import type { Delivery, JsonValue, Queue } from "@madarch/contract-queue";
import { CronExpressionParser } from "cron-parser";

export type Broker = {
  store: AutomationStore;
  queue: Queue;
  translations?: boolean;
  workspaceEnabled?: ((id: string) => boolean) | undefined;
};
export const RUN = "automation.run";
export const DISPATCH = "automation.dispatch";
export const CRON = "automation.schedule";
const TRANSLATION_EVENT = "translation.event";
export const TRANSLATION_RUN = "translation.run";
const identity = (rule: AutomationRule) => [rule.ruleId, rule.revision];

export function nextOccurrence(rule: AutomationRule, after: string): Delivery | undefined {
  if (!("cron" in rule.trigger)) return;
  const { cron, timeZone } = rule.trigger;
  const at = CronExpressionParser.parse(cron, { tz: timeZone, currentDate: after }).next().toISOString();
  if (!at) return;
  const event = {
    id: JSON.stringify([...identity(rule), at]),
    workspaceId: rule.workspaceId,
    topic: CRON,
    payload: identity(rule),
  };
  return { channel: "automation", subscriptionId: CRON, event, notBefore: at };
}

export async function enqueueRun(
  { store, queue }: Broker,
  rule: AutomationRule,
  signal: AbortSignal,
  delivery?: Delivery,
  dispatch?: { readonly input: unknown },
) {
  const { workspaceId, ruleId, principalId, name, revision: ruleRevision } = rule;
  const runId = delivery
    ? JSON.stringify([delivery.subscriptionId, delivery.event.id, ruleId, ruleRevision])
    : crypto.randomUUID();
  const run = {
    runId,
    workspaceId,
    ruleId,
    ruleRevision,
    principalId,
    name,
    startedAt: new Date().toISOString(),
    status: "queued" as const,
  };
  const job: Delivery = {
    channel: "automation",
    subscriptionId: dispatch ? DISPATCH : RUN,
    retryLimit: 3,
    event: {
      id: runId,
      workspaceId,
      topic: RUN,
      payload: dispatch ? (dispatch.input as JsonValue) : (delivery?.event.payload ?? null),
    },
  };
  if (await store.queueRun(run, (tx) => queue.stage(tx, [job]), signal, delivery?.notBefore)) return run;
  return undefined;
}

async function dispatchCron(b: Broker, d: Delivery, at: string, payload: readonly unknown[], signal: AbortSignal) {
  const [id, revision] = payload;
  if (typeof id !== "string") return;
  const rule = await b.store.getRule(d.event.workspaceId, id, signal);
  if (!rule?.enabled || rule.revision !== revision) return;
  await enqueueRun(b, rule, signal, { ...d, event: { ...d.event, payload: null } });
  const next = nextOccurrence(rule, new Date(Math.max(Date.parse(at), Date.now())).toISOString());
  if (next) await b.queue.enqueue([next], signal);
}
async function dispatchTranslation(b: Broker, d: Delivery, signal: AbortSignal): Promise<void> {
  if (!b.translations) return;
  const job: Delivery = {
    channel: "automation",
    subscriptionId: TRANSLATION_RUN,
    retryLimit: 3,
    event: {
      id: JSON.stringify(["translation", d.event.id]),
      workspaceId: d.event.workspaceId,
      topic: TRANSLATION_RUN,
      payload: d.event.payload,
    },
  };
  await b.queue.enqueue([job], signal);
}
async function dispatchIfCron(b: Broker, d: Delivery, signal: AbortSignal): Promise<boolean> {
  if (d.subscriptionId !== CRON || !d.notBefore || !Array.isArray(d.event.payload)) return false;
  await dispatchCron(b, d, d.notBefore, d.event.payload, signal);
  return true;
}
async function dispatchRules(b: Broker, d: Delivery, signal: AbortSignal): Promise<void> {
  const { workspaceId, topic } = d.event;
  for (const rule of await b.store.schedules(workspaceId, signal)) {
    if ("topic" in rule.trigger && rule.trigger.topic === topic) await enqueueRun(b, rule, signal, d);
  }
}
export async function dispatchTrigger(b: Broker, d: Delivery, signal: AbortSignal): Promise<void> {
  if (await dispatchIfCron(b, d, signal)) return;
  if (d.subscriptionId === TRANSLATION_EVENT) return dispatchTranslation(b, d, signal);
  if (d.subscriptionId === "automation.event") await dispatchRules(b, d, signal);
}
