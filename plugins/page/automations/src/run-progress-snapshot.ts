import { type UiDependencyNode, jsonObject, type JsonValue } from "@madarch/contract-ui";
import { actorKindLabel, t, viaLabel } from "./messages.ts";
import { collectProgress, fillLogs, type ProgressData } from "./run-progress-log.ts";
import type { RunLogEntry, RunProgressSnapshot, TokenUsageRow } from "./run-progress-model.ts";
import {
  budgetOf,
  countersOf,
  parseNodes,
  rowText,
  rowValue,
  selectedTypes,
  sourcesOf,
  usageRows,
} from "./run-progress-parse.ts";
import { fText, runStatusOf, runTitle, type Bindings, type Row } from "./rows.tsx";

type Json = JsonValue | undefined;

export type SnapshotInput = {
  readonly run: Row;
  readonly progress: readonly Row[];
  readonly producers?: ReadonlyMap<string, Json>;
  readonly fill?: Row | undefined;
  readonly rule?: Row | undefined;
  readonly b: Bindings;
  readonly runId: string;
};
type SnapshotRun = NonNullable<RunProgressSnapshot["run"]>;
const RUN_STATUS: Readonly<Record<string, SnapshotRun["status"]>> = {
  queued: "queued",
  running: "running",
  completed: "completed",
  partial: "partial",
  failed: "failed",
  cancelled: "cancelled",
  skipped: "skipped",
  denied: "denied",
  revoked: "revoked",
  unknown: "unknown",
};
const TRIGGERS: Readonly<Record<string, NonNullable<SnapshotRun["trigger"]>>> = {
  manual: "manual",
  event: "event",
  schedule: "schedule",
  "automation:manual": "manual",
  "automation:event": "event",
  "automation:schedule": "schedule",
};
const isLocalActor = (actor: Row) => rowText(actor, "id") === "local" || rowText(actor, "name") === "local";
function actorLabel(run: Row): string | undefined {
  const actor = jsonObject(jsonObject(rowValue(run, "audit"))?.actor);
  if (!actor) return undefined;
  if (isLocalActor(actor)) return t("actor-local-owner");
  const kind = rowText(actor, "kind");
  if (kind === "automation") return t("actor-kind-automation");
  const name = rowText(actor, "name");
  if (kind === "system") return actorKindLabel(kind);
  return name || (kind ? actorKindLabel(kind) : undefined);
}
function initiatorOf(run: Row): string | undefined {
  const actor = actorLabel(run);
  const via = rowText(jsonObject(rowValue(run, "audit")), "via");
  const viaText = via ? viaLabel(via) : undefined;
  if (actor === t("actor-kind-automation") && via?.startsWith("automation:") && viaText) return viaText;
  const parts = [actor, viaText].filter((part): part is string => part !== undefined);
  return parts.length ? parts.join(" · ") : undefined;
}
function triggerOf(run: Row): SnapshotRun["trigger"] | undefined {
  const raw =
    rowText(jsonObject(rowValue(run, "trigger")), "kind") ?? rowText(jsonObject(rowValue(run, "audit")), "via");
  return raw ? TRIGGERS[raw] : undefined;
}
type RunInput = Pick<SnapshotInput, "run" | "rule" | "b" | "runId">;
function runIdentity(
  props: RunInput,
): Pick<SnapshotRun, "runId" | "status" | "initiator" | "trigger" | "ruleRevision"> {
  const { run, b, runId } = props;
  const initiator = initiatorOf(run);
  const trigger = triggerOf(run);
  const ruleRevision = fText(run, b.runFields?.ruleRevision);
  return {
    runId: fText(run, b.runFields?.id) || runId,
    status: RUN_STATUS[runStatusOf(b, run)] ?? "unknown",
    ...(initiator ? { initiator } : {}),
    ...(trigger ? { trigger } : {}),
    ...(ruleRevision ? { ruleRevision } : {}),
  };
}
function runStartTiming(run: Row, b: Bindings): Pick<SnapshotRun, "queuedAt" | "startedAt"> {
  const queuedAt = fText(run, b.runFields?.queuedAt);
  const startedAt = fText(run, b.runFields?.startedAt);
  return { ...(queuedAt ? { queuedAt } : {}), ...(startedAt ? { startedAt } : {}) };
}
function runEndTiming(run: Row, b: Bindings): Pick<SnapshotRun, "finishedAt" | "error"> {
  const finishedAt = fText(run, b.runFields?.finishedAt);
  const error = fText(run, b.runFields?.error);
  return { ...(finishedAt ? { finishedAt } : {}), ...(error ? { error } : {}) };
}
function runTiming(run: Row, b: Bindings): Pick<SnapshotRun, "queuedAt" | "startedAt" | "finishedAt" | "error"> {
  return { ...runStartTiming(run, b), ...runEndTiming(run, b) };
}
function runSnapshot(props: RunInput): SnapshotRun {
  return { ...runIdentity(props), ...runTiming(props.run, props.b) };
}
function snapshotExtras(
  rule: Row | undefined,
  fill: Row | undefined,
  b: Bindings,
  usage: Json,
): Pick<RunProgressSnapshot, "selectedTypes" | "sources" | "budget"> {
  const selected = selectedTypes(rule, b);
  const sources = sourcesOf(fill, rule, b);
  const budget = budgetOf(fill, usage, rule, b);
  return {
    ...(selected ? { selectedTypes: selected } : {}),
    ...(sources ? { sources } : {}),
    ...(budget ? { budget } : {}),
  };
}
type Payload = {
  readonly nodes: readonly UiDependencyNode[];
  readonly usage: readonly TokenUsageRow[] | undefined;
  readonly counters: RunProgressSnapshot["counters"] | undefined;
  readonly logs: readonly RunLogEntry[];
};
function snapshotPayload(payload: Payload): Pick<RunProgressSnapshot, "nodes" | "usage" | "counters" | "logs"> {
  const { nodes, usage, counters, logs } = payload;
  return {
    ...(nodes.length ? { nodes } : {}),
    ...(usage ? { usage } : {}),
    ...(counters ? { counters } : {}),
    ...(logs.length ? { logs } : {}),
  };
}
function liveCounters(nodes: readonly UiDependencyNode[]): Payload["counters"] {
  if (!nodes.length) return undefined;
  const total = (key: string) => nodes.reduce((sum, node) => sum + (node.counters[key] ?? 0), 0);
  return {
    created: total("created"),
    updated: total("updated"),
    deleted: total("deleted"),
    fresh: total("fresh"),
    skipped: nodes.filter((node) => node.status === "skipped").length,
    failed: nodes.filter((node) => node.status === "failed").length,
  };
}
function payloadOf(collected: ProgressData, fill: Row | undefined, producers: SnapshotInput["producers"]): Payload {
  const reportNodes = parseNodes(fill?.nodes);
  const nodes = reportNodes.length ? reportNodes : collected.nodes;
  return {
    nodes,
    usage: usageRows(fill?.usage) ?? usageRows(collected.usage),
    counters: countersOf(fill) ?? liveCounters(nodes),
    logs: [...collected.logs, ...fillLogs(fill, producers)],
  };
}
export function buildRunProgressSnapshot(input: SnapshotInput): RunProgressSnapshot {
  const { run, progress, fill, rule, b, runId, producers } = input;
  const collected = collectProgress(progress, producers);
  const payload = payloadOf(collected, fill, producers);
  return {
    title: runTitle(run, rule, b) || t("run-details"),
    run: runSnapshot({ run, rule, b, runId }),
    ...snapshotExtras(rule, fill, b, collected.usage),
    ...snapshotPayload(payload),
  };
}
