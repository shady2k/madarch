import { jsonObject, type JsonValue, type UiDependencyNode } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { RunProgressSnapshot, TokenUsageRow } from "./run-progress-model.ts";
import type { Bindings, Row } from "./rows.tsx";

type Json = JsonValue | undefined;

export const arrayOf = (value: Json): readonly JsonValue[] =>
  Array.isArray(value) ? (value as readonly JsonValue[]) : [];
export const rowsOf = (value: unknown): readonly Row[] =>
  arrayOf(value as Json)
    .map(jsonObject)
    .filter((item): item is Row => item !== undefined);
export const text = (value: Json): string | undefined => (typeof value === "string" && value ? value : undefined);
export const rowText = (row: Row | undefined, key: string): string | undefined => (row ? text(row[key]) : undefined);
export const rowValue = (row: Row | undefined, key: string): Json => row?.[key];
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
function numberRecord(value: Json): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const [key, item] of Object.entries(jsonObject(value) ?? {})) {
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
export function parseNodes(value: Json): readonly UiDependencyNode[] {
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
export function usageRows(value: Json): readonly TokenUsageRow[] | undefined {
  const usage = jsonObject(value);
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
function finiteNumber(value: Json): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function counterValues(raw: Row): RunProgressSnapshot["counters"] | undefined {
  const created = finiteNumber(rowValue(raw, "created"));
  const updated = finiteNumber(rowValue(raw, "updated"));
  const deleted = finiteNumber(rowValue(raw, "deleted"));
  const fresh = finiteNumber(rowValue(raw, "fresh"));
  const skipped = finiteNumber(rowValue(raw, "skipped"));
  const failed = finiteNumber(rowValue(raw, "errors"));
  if (
    created === undefined ||
    updated === undefined ||
    deleted === undefined ||
    fresh === undefined ||
    skipped === undefined ||
    failed === undefined
  ) {
    return undefined;
  }
  return { created, updated, deleted, fresh, skipped, failed };
}
export function countersOf(fill: Row | undefined): RunProgressSnapshot["counters"] | undefined {
  const raw = fill ? jsonObject(rowValue(fill, "counters")) : undefined;
  return raw ? counterValues(raw) : undefined;
}
function ruleInput(rule: Row | undefined, b: Bindings): Row | undefined {
  const key = b.ruleFields?.input;
  return rule && key ? jsonObject(rule[key]) : undefined;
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
  const source = jsonObject(ruleInput(rule, b)?.source);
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
  usage: Json,
  rule: Row | undefined,
  b: Bindings,
): RunProgressSnapshot["budget"] {
  const own = numberField(jsonObject(jsonObject(fill?.usage)?.budget ?? jsonObject(usage)?.budget), "maxTokens");
  if (own !== null) return { maxTokens: own };
  const configured = numberField(jsonObject(ruleInput(rule, b)?.budget), "maxTokens");
  return configured === null ? undefined : { maxTokens: configured };
}
