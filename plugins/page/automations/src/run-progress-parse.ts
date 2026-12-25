import { record, type UiDependencyNode } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { RunProgressSnapshot, TokenUsageRow } from "./run-progress-model.ts";
import type { Bindings, Row } from "./rows.tsx";

export const arrayOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
export const rowsOf = (value: unknown): readonly Row[] =>
  arrayOf(value)
    .map(record)
    .filter((item): item is Row => item !== undefined);
export const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
export const rowText = (row: Row | undefined, key: string): string | undefined => (row ? text(row[key]) : undefined);
export const rowValue = (row: Row | undefined, key: string): unknown => row?.[key];
export const numberField = (row: Row | undefined, key: string): number | null => {
  const value = rowValue(row, key);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};
const STATUS_VALUES: readonly string[] = ["pending", "waiting", "running", "done", "skipped", "failed"];
const REASON_VALUES: readonly string[] = ["selected", "dependency", "gap", "split"];
const isStatus = (value: string | undefined): value is UiDependencyNode["status"] =>
  value !== undefined && STATUS_VALUES.includes(value);
const isReason = (value: string | undefined): value is UiDependencyNode["reason"] =>
  value !== undefined && REASON_VALUES.includes(value);
function numberRecord(value: unknown): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [key, item] of Object.entries(record(value) ?? {})) {
    if (typeof item === "number" && Number.isFinite(item)) out[key] = item;
  }
  return out;
}
const nodeText = (raw: Row, key: string, fallback = "") => rowText(raw, key) ?? fallback;
type OptionalNodeFields = Pick<UiDependencyNode, "parentId" | "summary" | "error" | "skipReason">;
function nodeOptional(raw: Row): Partial<OptionalNodeFields> {
  const parentId = rowText(raw, "parentId");
  const summary = rowText(raw, "summary");
  const error = rowText(raw, "error");
  const skipReason = rowText(raw, "skipReason");
  return {
    ...(parentId ? { parentId } : {}),
    ...(summary ? { summary } : {}),
    ...(error ? { error } : {}),
    ...(skipReason ? { skipReason } : {}),
  };
}
function nodeOf(raw: Row): UiDependencyNode | undefined {
  const id = rowText(raw, "id");
  const title = rowText(raw, "title");
  const status = rowText(raw, "status");
  const reason = rowText(raw, "reason");
  if (!id || !title || !isStatus(status) || !isReason(reason)) return undefined;
  const dependsOn = arrayOf(raw.dependsOn).filter((item): item is string => typeof item === "string");
  return {
    id,
    title,
    kind: nodeText(raw, "kind"),
    unit: nodeText(raw, "unit"),
    pluginId: nodeText(raw, "pluginId"),
    pluginName: nodeText(raw, "pluginName"),
    dependsOn,
    reason,
    status,
    counters: numberRecord(raw.counters),
    ...nodeOptional(raw),
  };
}
export function parseNodes(value: unknown): readonly UiDependencyNode[] {
  return rowsOf(value)
    .map(nodeOf)
    .filter((node): node is UiDependencyNode => node !== undefined);
}
export function updateNode(nodes: readonly UiDependencyNode[], raw: Row): readonly UiDependencyNode[] {
  const next = nodeOf(raw);
  if (!next) return nodes;
  return nodes.some((node) => node.id === next.id)
    ? nodes.map((node) => (node.id === next.id ? next : node))
    : [...nodes, next];
}
export function usageRows(value: unknown): readonly TokenUsageRow[] | undefined {
  const usage = record(value);
  if (!usage) return undefined;
  const models = rowsOf(usage.byModel).map((row) => ({
    provider: rowText(row, "providerId") ?? null,
    model: rowText(row, "modelId") ?? null,
    inputTokens: numberField(row, "inputTokens"),
    outputTokens: numberField(row, "outputTokens"),
    cacheReadTokens: numberField(row, "cacheReadTokens"),
    cacheWriteTokens: numberField(row, "cacheWriteTokens"),
    totalTokens: numberField(row, "totalTokens"),
  }));
  if (models.length) return models;
  const total = numberField(usage, "totalTokens");
  if (total === null) return undefined;
  const empty = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
  return [{ provider: null, model: null, ...empty, totalTokens: total }];
}
const COUNTER_KEYS = ["created", "updated", "deleted", "fresh", "skipped", "errors"] as const;
type CounterKey = (typeof COUNTER_KEYS)[number];
const isCounterKey = (value: string): value is CounterKey => (COUNTER_KEYS as readonly string[]).includes(value);
function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function counterValues(raw: Row): Partial<Record<CounterKey, number>> | undefined {
  const counters: Partial<Record<CounterKey, number>> = {};
  let count = 0;
  for (const [key, item] of Object.entries(raw)) {
    if (!isCounterKey(key)) continue;
    const value = finiteNumber(item);
    if (value === undefined) return undefined;
    counters[key] = value;
    count += 1;
  }
  return count === COUNTER_KEYS.length ? counters : undefined;
}
export function countersOf(fill: Row | undefined): RunProgressSnapshot["counters"] | undefined {
  const raw = fill ? record(rowValue(fill, "counters")) : undefined;
  return raw ? (counterValues(raw) as RunProgressSnapshot["counters"] | undefined) : undefined;
}
function ruleInput(rule: Row | undefined, b: Bindings): Row | undefined {
  const key = b.ruleFields?.input;
  return rule && key ? record(rule[key]) : undefined;
}
export function selectedTypes(rule: Row | undefined, b: Bindings): readonly string[] | undefined {
  if (!rule) return undefined;
  const kinds = arrayOf(ruleInput(rule, b)?.kinds).filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
  return kinds.length ? kinds : [t("all-types")];
}
function sourceEntry(row: Row): string | undefined {
  const label = rowText(row, "label") ?? rowText(row, "id");
  return [label, rowText(row, "kind"), rowText(row, "revision")].filter(Boolean).join(" · ") || undefined;
}
export function sourcesOf(fill: Row | undefined, rule: Row | undefined, b: Bindings): readonly string[] | undefined {
  const reported = rowsOf(fill?.sources)
    .map(sourceEntry)
    .filter((entry): entry is string => entry !== undefined);
  if (reported.length) return reported;
  const source = record(ruleInput(rule, b)?.source);
  if (!source) return undefined;
  const parts = [
    rowText(source, "repository"),
    rowText(source, "path"),
    rowText(source, "kind"),
    rowText(source, "revision"),
  ];
  const label = parts.filter(Boolean).join(" · ");
  return label ? [label] : undefined;
}
export function budgetOf(
  fill: Row | undefined,
  usage: unknown,
  rule: Row | undefined,
  b: Bindings,
): RunProgressSnapshot["budget"] {
  const own = numberField(record(record(fill?.usage)?.budget ?? record(usage)?.budget), "maxTokens");
  if (own !== null) return { maxTokens: own };
  const configured = numberField(record(ruleInput(rule, b)?.budget), "maxTokens");
  return configured === null ? undefined : { maxTokens: configured };
}
