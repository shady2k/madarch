import type { Audit, SafeJson } from "@madarch/contract-audit";
import type { AutomationRule, AutomationRun, AutomationStore } from "@madarch/contract-automation";
import type { Delivery, JsonValue, Queue } from "@madarch/contract-queue";
import { CronExpressionParser } from "cron-parser";

export type Broker = {
  store: AutomationStore;
  queue: Queue;
  translations?: boolean;
  /** Returns configured target locales; empty means translation dispatch is disabled. */
  translationLanguages?: ((workspaceId: string, signal: AbortSignal) => Promise<readonly string[]>) | undefined;
  translationEligible?:
    | ((event: Delivery["event"], fields: readonly string[], signal: AbortSignal) => Promise<boolean>)
    | undefined;
  safeFor?: ((name: string, input: unknown) => SafeJson) | undefined;
  workspaceEnabled?: ((id: string) => boolean) | undefined;
  eventAvailable?: ((topic: string, workspaceId?: string) => boolean) | undefined;
};
export const RUN = "automation.run";
export const DISPATCH = "automation.dispatch";
export const CRON = "automation.schedule";
const TRANSLATION_EVENT = "translation.event";
export const TRANSLATION_RUN = "translation.run";
type CronIdentity = readonly [ruleId: string, revision: string];
const identity = (rule: AutomationRule): CronIdentity => [rule.ruleId, rule.revision];

function isCronIdentity(payload: JsonValue): payload is CronIdentity {
  return (
    Array.isArray(payload) && payload.length === 2 && typeof payload[0] === "string" && typeof payload[1] === "string"
  );
}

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

export const inputFor = (rule: AutomationRule, job: Delivery) =>
  job.subscriptionId === DISPATCH || (rule.input === undefined && job.event.payload !== null)
    ? job.event.payload
    : rule.input;

function triggerOf(rule: AutomationRule, delivery?: Delivery): NonNullable<AutomationRun["trigger"]> {
  if (!delivery) return { kind: "manual" };
  if (delivery.subscriptionId === CRON && delivery.notBefore && "cron" in rule.trigger) {
    const { cron, timeZone } = rule.trigger;
    return { kind: "schedule", cron, timeZone, scheduledAt: delivery.notBefore };
  }
  return { kind: "event", topic: delivery.event.topic, eventId: delivery.event.id };
}

function runVia(kind: NonNullable<AutomationRun["trigger"]>["kind"]): Audit["via"] {
  if (kind === "manual") return "automation:manual";
  return kind === "schedule" ? "automation:schedule" : "automation:event";
}
function snapshotOf(rule: AutomationRule, runId: string, delivery?: Delivery, initiator?: Audit["causedBy"]) {
  const { workspaceId, ruleId, principalId, name, revision: ruleRevision } = rule;
  const trigger = triggerOf(rule, delivery);
  const cause = initiator ?? delivery?.event.cause;
  const audit: Audit = {
    actor: { kind: "automation", id: ruleId, name },
    via: runVia(trigger.kind),
    effectivePrincipal: { id: principalId, revision: ruleRevision, scope: { permissions: [] } },
    ...(cause && { causedBy: cause }),
    runId,
  };
  const queuedAt = new Date().toISOString();
  return {
    runId,
    workspaceId,
    ruleId,
    ruleRevision,
    principalId,
    name,
    startedAt: queuedAt,
    queuedAt,
    trigger,
    audit,
    status: "queued" as const,
  };
}
function jobFor(
  { workspaceId, runId }: AutomationRun,
  delivery?: Delivery,
  dispatch?: { readonly input: unknown },
): Delivery {
  return {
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
}
export async function enqueueRun(
  { store, queue, safeFor }: Broker,
  rule: AutomationRule,
  signal: AbortSignal,
  delivery?: Delivery,
  dispatch?: { readonly input: unknown },
  initiator?: Audit["causedBy"],
  safeParams?: SafeJson,
) {
  const { ruleId, revision: ruleRevision } = rule;
  const runId = delivery
    ? JSON.stringify([delivery.subscriptionId, delivery.event.id, ruleId, ruleRevision])
    : crypto.randomUUID();
  const run = snapshotOf(rule, runId, delivery, initiator);
  const job = jobFor(run, delivery, dispatch);
  const snapshot = { ...run, safeParams: safeParams ?? safeFor?.(rule.operation, inputFor(rule, job)) ?? null };
  if (await store.queueRun(snapshot, (tx) => queue.stage(tx, [job]), signal, delivery?.notBefore)) return snapshot;
  return undefined;
}

async function dispatchCron(b: Broker, d: Delivery, at: string, payload: CronIdentity, signal: AbortSignal) {
  const [id, revision] = payload;
  const rule = await b.store.getRule(d.event.workspaceId, id, signal);
  if (!rule?.enabled || rule.revision !== revision) return;
  await enqueueRun(b, rule, signal, { ...d, event: { ...d.event, payload: null } });
  const next = nextOccurrence(rule, new Date(Math.max(Date.parse(at), Date.now())).toISOString());
  if (next) await b.queue.enqueue([next], signal);
}
function translationCandidate(event: Delivery["event"]) {
  const payload = event.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || !("target" in payload))
    return { event, fields: undefined };
  const fields = Array.isArray(payload.fields)
    ? payload.fields.filter((key): key is string => typeof key === "string")
    : [];
  return { event: { ...event, payload: payload.target }, fields };
}

async function hasTranslationLanguages(b: Broker, workspaceId: string, signal: AbortSignal) {
  const languages = await b.translationLanguages?.(workspaceId, signal);
  return languages === undefined || languages.length > 0;
}

async function acceptsTranslation(
  b: Broker,
  event: Delivery["event"],
  fields: readonly string[] | undefined,
  signal: AbortSignal,
) {
  return (
    event.topic === "graph.batch.committed" ||
    fields === undefined ||
    (await b.translationEligible?.(event, fields, signal)) !== false
  );
}

async function dispatchTranslation(b: Broker, d: Delivery, signal: AbortSignal): Promise<void> {
  if (!b.translations) return;
  if (!(await hasTranslationLanguages(b, d.event.workspaceId, signal))) return;
  if (b.eventAvailable && !b.eventAvailable(d.event.topic, d.event.workspaceId)) return;
  const { event, fields } = translationCandidate(d.event);
  if (!(await acceptsTranslation(b, event, fields, signal))) return;
  const job: Delivery = {
    channel: "automation",
    subscriptionId: TRANSLATION_RUN,
    retryLimit: 3,
    event: {
      id: JSON.stringify(["translation", d.event.id]),
      workspaceId: d.event.workspaceId,
      topic: TRANSLATION_RUN,
      sourceTopic: d.event.topic,
      payload: event.payload,
      ...(d.event.cause && { cause: d.event.cause }),
    },
  };
  await b.queue.enqueue([job], signal);
}
async function dispatchIfCron(b: Broker, d: Delivery, signal: AbortSignal): Promise<boolean> {
  if (d.subscriptionId !== CRON || !d.notBefore || !Array.isArray(d.event.payload)) return false;
  if (isCronIdentity(d.event.payload)) await dispatchCron(b, d, d.notBefore, d.event.payload, signal);
  return true;
}
async function dispatchRules(b: Broker, d: Delivery, signal: AbortSignal): Promise<void> {
  const { workspaceId, topic } = d.event;
  if (b.eventAvailable && !b.eventAvailable(topic, workspaceId)) return;
  for (const rule of await b.store.schedules(workspaceId, signal)) {
    if ("topic" in rule.trigger && rule.trigger.topic === topic) await enqueueRun(b, rule, signal, d);
  }
}
export async function dispatchTrigger(b: Broker, d: Delivery, signal: AbortSignal): Promise<void> {
  if (await dispatchIfCron(b, d, signal)) return;
  if (d.subscriptionId === TRANSLATION_EVENT) return dispatchTranslation(b, d, signal);
  if (d.subscriptionId === "automation.event") await dispatchRules(b, d, signal);
}
