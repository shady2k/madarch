import { lookupMetadataTitle } from "@madarch/contract-i18n";
import { type UiDependencyNode, jsonObject, type JsonValue } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { parseNodes, rowText, rowsOf, updateNode } from "./run-progress-parse.ts";
import type { RunLogEntry } from "./run-progress-model.ts";
import type { Row } from "./rows.tsx";

type Json = JsonValue | undefined;

function jsonText(value: Json): string {
  const encoded = JSON.stringify(value, null, 2) as string | undefined;
  return encoded ?? "undefined";
}
function detailOf(value: Json): string | undefined {
  if (value === undefined || value === null) return undefined;
  return typeof value === "string" ? value : jsonText(value);
}
function makeLog(
  id: string,
  at: string | undefined,
  level: RunLogEntry["level"],
  source: string,
  message: string | undefined,
  detail?: string,
): RunLogEntry | undefined {
  if (!at || !message) return undefined;
  return { id, at, level, source, message, ...(detail ? { detail } : {}) };
}
const LEVELS = new Set<string>(["debug", "info", "warn", "error"]);
const levelOf = (value: string | undefined): RunLogEntry["level"] =>
  value !== undefined && LEVELS.has(value) ? (value as RunLogEntry["level"]) : "info";
function pushLog(logs: RunLogEntry[], entry: RunLogEntry | undefined): void {
  if (entry) logs.push(entry);
}
function progressLog(event: Row, value: Row, index: number): RunLogEntry | undefined {
  const phase = rowText(value, "phase");
  const message = phase === "executing" ? t("phase-executing") : t("progress");
  return makeLog(`progress:${String(index)}`, rowText(event, "at"), "info", t("progress"), message, jsonText(value));
}
const historicalLogKeys = [
  [/^Started /, "legacy-log-started"],
  [/^Finished .+: done$/, "legacy-log-completed"],
  [/^Finished .+: failed$/, "legacy-log-failed"],
  [/^Skipped |^Finished .+: skipped$/, "legacy-log-skipped"],
] as const;

function historicalLogMessage(message: string | undefined): string {
  const match = historicalLogKeys.find(([pattern]) => pattern.test(message ?? ""));
  return t(match?.[1] ?? "log-diagnostic");
}
type ProducerCatalog = ReadonlyMap<string, Json>;
function producerLabel(catalog: ProducerCatalog, id?: string, locales?: Json): string {
  return lookupMetadataTitle("fill.producer", id ?? "", locales ?? catalog.get(id ?? "")) ?? t("producer");
}
function fillEventLog(event: Row, value: Row, index: number, catalog: ProducerCatalog): RunLogEntry | undefined {
  const entry = jsonObject(value.entry);
  if (!entry) return progressLog(event, value, index);
  const id = rowText(entry, "id") ?? `event:${String(index)}`;
  const at = rowText(entry, "at") ?? rowText(event, "at");
  const producer = rowText(entry, "source");
  const source = producerLabel(catalog, producer, entry.sourceLocales);
  const raw = rowText(entry, "message");
  const message =
    lookupMetadataTitle("fill.log", rowText(entry, "code") ?? "", entry.locales) ?? historicalLogMessage(raw);
  const detail = [producer, raw, detailOf(entry.detail)].filter(Boolean).join("\n");
  return makeLog(id, at, levelOf(rowText(entry, "level")), source, message, detail);
}
function diagnosticsAt(value: Row, at: string | undefined): readonly RunLogEntry[] {
  return rowsOf(value.diagnostics).flatMap((item, index) => {
    const message = [rowText(item, "code"), rowText(item, "message")].filter(Boolean).join(" · ");
    const entry = makeLog(
      `diagnostic:${String(index)}`,
      at,
      "warn",
      t("plan-diagnostics"),
      t("log-diagnostic"),
      message,
    );
    return entry ? [entry] : [];
  });
}
export type ProgressData = {
  nodes: readonly UiDependencyNode[];
  readonly logs: RunLogEntry[];
  usage: Row | undefined;
};
function applyPlan(data: ProgressData, type: string | undefined, value: Row, event: Row): boolean {
  if (type === "plan.initialized" || type === "plan.updated") {
    data.nodes = parseNodes(value.nodes);
    data.logs.push(...diagnosticsAt(value, rowText(event, "at")));
    return true;
  }
  if (type !== "node.updated") return false;
  const node = jsonObject(value.node);
  if (node) data.nodes = updateNode(data.nodes, node);
  return true;
}
function applyEvent(data: ProgressData, event: Row, index: number, catalog: ProducerCatalog): void {
  const value = jsonObject(event.value);
  if (!value) return;
  const kind = rowText(event, "kind");
  if (kind === "usage") {
    data.usage = value;
    return;
  }
  if (kind !== "progress") return;
  const type = rowText(value, "type");
  if (applyPlan(data, type, value, event)) return;
  pushLog(data.logs, type === "log" ? fillEventLog(event, value, index, catalog) : progressLog(event, value, index));
}
export function collectProgress(progress: readonly Row[], catalog: ProducerCatalog = new Map()): ProgressData {
  const data: ProgressData = { nodes: [], logs: [], usage: undefined };
  progress.forEach((event, index) => {
    applyEvent(data, event, index, catalog);
  });
  return data;
}
function problemLogs(fill: Row, at: string, catalog: ProducerCatalog): readonly RunLogEntry[] {
  return rowsOf(fill.problems).flatMap((problem, index) => {
    const message = [rowText(problem, "path"), rowText(problem, "message")].filter(Boolean).join(" · ");
    const entry = makeLog(
      `problem:${String(index)}`,
      at,
      "error",
      producerLabel(catalog, rowText(problem, "producerId")),
      t("log-diagnostic"),
      message,
    );
    return entry ? [entry] : [];
  });
}
function producerLogs(fill: Row, at: string, catalog: ProducerCatalog): readonly RunLogEntry[] {
  return rowsOf(fill.producers).flatMap((producer, index) => {
    const error = rowText(producer, "error");
    if (!error) return [];
    const entry = makeLog(
      `producer:${String(index)}`,
      at,
      "error",
      producerLabel(catalog, rowText(producer, "producerId")),
      t("log-diagnostic"),
      error,
    );
    return entry ? [entry] : [];
  });
}
export function fillLogs(fill: Row | undefined, catalog: ProducerCatalog = new Map()): readonly RunLogEntry[] {
  if (!fill) return [];
  const at = rowText(fill, "finishedAt") ?? rowText(fill, "startedAt");
  if (!at) return [];
  return [...problemLogs(fill, at, catalog), ...producerLogs(fill, at, catalog), ...diagnosticsAt(fill, at)];
}
