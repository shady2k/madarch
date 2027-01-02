import type { EventLogEntry } from "./index.ts";
export const eventOperationCodes = ["create", "update", "delete", "read", "write", "access", "run", "unknown"] as const;
export const eventResultCodes = [
  "success",
  "rolled-back",
  "denied",
  "error",
  "aborted",
  "unknown",
  "queued",
  "running",
  "completed",
  "partial",
  "cancelled",
] as const;

export type EventOperationCode = (typeof eventOperationCodes)[number];
export type EventResultCode = (typeof eventResultCodes)[number];
export type EventFamily = "fact" | "operation" | "access" | "run" | "other";
export interface EventPresentation {
  readonly version: 1;
  readonly family: EventFamily;
  readonly operation: EventOperationCode;
  readonly result: EventResultCode;
}

type Definition = {
  readonly family: EventFamily;
  readonly operation: EventOperationCode;
  readonly result: EventResultCode;
  readonly results?: Readonly<Partial<Record<string, EventResultCode>>>;
  readonly field?: "status" | "outcome";
};
const fact = (operation: "create" | "update" | "delete"): Definition => ({
  family: "fact",
  operation,
  result: "success",
});
const access: Definition = { family: "access", operation: "access", result: "denied" };
const run = (result: EventResultCode): Definition => ({ family: "run", operation: "run", result });
const runResults = {
  queued: "queued",
  running: "running",
  completed: "completed",
  partial: "partial",
  failed: "error",
  cancelled: "cancelled",
  skipped: "cancelled",
  revoked: "cancelled",
  denied: "denied",
  unknown: "unknown",
} as const;
const receipt: Definition = {
  family: "operation",
  operation: "unknown",
  result: "unknown",
  field: "outcome",
  results: { committed: "success", rolled_back: "rolled-back", denied: "denied", failed: "error", aborted: "aborted" },
};
const other: Definition = { family: "other", operation: "unknown", result: "unknown" };

/** Definitions for v1 journal payloads. Unregistered topics do not imply success. */
export const eventDefinitions: Readonly<Record<string, Definition>> = {
  "entity.created": fact("create"),
  "entity.updated": fact("update"),
  "entity.deleted": fact("delete"),
  "relation.created": fact("create"),
  "relation.updated": fact("update"),
  "relation.deleted": fact("delete"),
  "graph.supported": fact("create"),
  "graph.revoked": fact("delete"),
  "operation.receipt": receipt,
  "auth.request.rejected": access,
  "auth.token.rejected": access,
  "automation.queued": run("queued"),
  "automation.run.started": run("running"),
  "automation.run.progress": run("running"),
  "automation.run.finished": { ...run("unknown"), field: "status", results: runResults },
  "automation.run.cancelled": run("cancelled"),
  "fill.chunk.completed": run("running"),
  "fill.run.finished": { ...run("unknown"), field: "status", results: runResults },
};

export const errorEventResults = ["rolled-back", "denied", "error"] as const satisfies readonly EventResultCode[];
export const isEventError = (result: EventResultCode): boolean => errorEventResults.some((code) => code === result);
export const legacyReceiptSummary = "^([a-zA-Z][a-zA-Z0-9_.-]*) *[(]([a-zA-Z_]+)[)]$";
const receiptSummaryPattern = new RegExp(legacyReceiptSummary);
type JournalValue = object | string | number | boolean | null | undefined;
type JournalPayload = Readonly<Record<string, JournalValue>>;
function isJournalPayload(value: unknown): value is JournalPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const allowed = ["object", "string", "number", "boolean", "undefined"];
  return Object.values(value).every((field) => allowed.includes(typeof field));
}

export function eventPayload(value: EventLogEntry["payload"]): JournalPayload | undefined {
  return isJournalPayload(value) ? value : undefined;
}

const payloadText = (value: JournalValue): string | undefined =>
  typeof value === "string" && value.length ? value : undefined;

type JournalRow = Pick<EventLogEntry, "topic" | "summary"> & Partial<Pick<EventLogEntry, "payload">>;
const existingResult = (results: Definition["results"], raw: string): EventResultCode | undefined =>
  results && Object.hasOwn(results, raw) ? results[raw] : undefined;

function historicalReceiptOutcome(family: EventFamily, summary?: string) {
  return family === "operation" ? receiptSummaryPattern.exec(summary?.trim() ?? "")?.[2]?.toLowerCase() : undefined;
}
function projectResult(def: Definition, payload: ReturnType<typeof eventPayload>, summary?: string): EventResultCode {
  if (!def.field) return def.result;
  const raw = payloadText(payload?.[def.field]) ?? historicalReceiptOutcome(def.family, summary) ?? "";
  return existingResult(def.results, raw) ?? def.result;
}

function projectOperation(def: Definition, payload: ReturnType<typeof eventPayload>): EventOperationCode {
  const mode = payload?.mode;
  if (def.family === "operation" && (mode === "read" || mode === "write")) return mode;
  return def.operation;
}

export function projectEventPresentation(event: JournalRow): EventPresentation {
  const def = Object.hasOwn(eventDefinitions, event.topic) ? (eventDefinitions[event.topic] ?? other) : other;
  const payload = eventPayload(event.payload);
  return {
    version: 1,
    family: def.family,
    operation: projectOperation(def, payload),
    result: projectResult(def, payload, event.summary),
  };
}
