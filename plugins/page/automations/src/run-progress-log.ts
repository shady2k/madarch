import { record, type UiDependencyNode } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { parseNodes, rowText, rowsOf, updateNode } from "./run-progress-parse.ts";
import type { RunLogEntry } from "./run-progress-model.ts";
import type { Row } from "./rows.tsx";

function jsonText(value: unknown): string {
  const encoded = JSON.stringify(value, null, 2);
  return typeof encoded === "string" ? encoded : String(value);
}
function detailOf(value: unknown): string | undefined {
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
  const type = rowText(value, "type");
  const phase = rowText(value, "phase");
  const message = phase === "executing" ? t("phase-executing") : (phase ?? type ?? t("progress"));
  const detail = phase || type ? undefined : jsonText(value);
  return makeLog(`progress:${String(index)}`, rowText(event, "at"), "info", t("progress"), message, detail);
}
function fillEventLog(event: Row, value: Row, index: number): RunLogEntry | undefined {
  const entry = record(value.entry);
  if (!entry) return progressLog(event, value, index);
  const id = rowText(entry, "id") ?? `event:${String(index)}`;
  const at = rowText(entry, "at") ?? rowText(event, "at");
  const detail = detailOf(entry.detail);
  return makeLog(
    id,
    at,
    levelOf(rowText(entry, "level")),
    rowText(entry, "source") ?? t("progress"),
    rowText(entry, "message"),
    detail,
  );
}
function diagnosticsAt(value: Row, at: string | undefined): readonly RunLogEntry[] {
  return rowsOf(value.diagnostics).flatMap((item, index) => {
    const message = [rowText(item, "code"), rowText(item, "message")].filter(Boolean).join(" · ");
    const entry = makeLog(`diagnostic:${String(index)}`, at, "warn", t("plan-diagnostics"), message);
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
  const node = record(value.node);
  if (node) data.nodes = updateNode(data.nodes, node);
  return true;
}
function applyEvent(data: ProgressData, event: Row, index: number): void {
  const value = record(event.value);
  if (!value) return;
  const kind = rowText(event, "kind");
  if (kind === "usage") {
    data.usage = value;
    return;
  }
  if (kind !== "progress") return;
  const type = rowText(value, "type");
  if (applyPlan(data, type, value, event)) return;
  pushLog(data.logs, type === "log" ? fillEventLog(event, value, index) : progressLog(event, value, index));
}
export function collectProgress(progress: readonly Row[]): ProgressData {
  const data: ProgressData = { nodes: [], logs: [], usage: undefined };
  progress.forEach((event, index) => {
    applyEvent(data, event, index);
  });
  return data;
}
function problemLogs(fill: Row, at: string): readonly RunLogEntry[] {
  return rowsOf(fill.problems).flatMap((problem, index) => {
    const message = [rowText(problem, "path"), rowText(problem, "message")].filter(Boolean).join(" · ");
    const source = rowText(problem, "producerId") ?? t("producer");
    const entry = makeLog(`problem:${String(index)}`, at, "error", source, message);
    return entry ? [entry] : [];
  });
}
function producerLogs(fill: Row, at: string): readonly RunLogEntry[] {
  return rowsOf(fill.producers).flatMap((producer, index) => {
    const error = rowText(producer, "error");
    if (!error) return [];
    const source = rowText(producer, "producerId") ?? t("producer");
    const entry = makeLog(`producer:${String(index)}`, at, "error", source, error);
    return entry ? [entry] : [];
  });
}
export function fillLogs(fill: Row | undefined): readonly RunLogEntry[] {
  if (!fill) return [];
  const at = rowText(fill, "finishedAt") ?? rowText(fill, "startedAt");
  if (!at) return [];
  return [...problemLogs(fill, at), ...producerLogs(fill, at), ...diagnosticsAt(fill, at)];
}
