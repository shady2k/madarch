import { fillWorkflow } from "@madarch/contract-automation";
import { record } from "@madarch/contract-ui";
import type { JsonValue } from "@madarch/contract-queue";
import { createQueuedAutomation } from "@madarch/plugin-automation-runtime";
import type { Host } from "./host.ts";

export const RUN_TTL_MS = 60 * 60 * 1000;
type TranslateFn = NonNullable<Parameters<typeof createQueuedAutomation>[1]>;
type TranslateEvent = Parameters<TranslateFn>[0];
type Status = "completed" | "failed" | "partial" | "cancelled" | "skipped" | "unknown" | "revoked" | "denied";

function triggerAccess(host: Host, event: TranslateEvent) {
  const access = host.current();
  if (!access.workspaceId || access.workspaceId !== event.workspaceId || !access.principal.id) return undefined;
  return { workspaceId: access.workspaceId, principalId: access.principal.id, permissions: access.permissions };
}

function translationAuthority(
  workspaceId: string,
  principalId: string,
  eventId: string,
  allowed: string[],
  writes: string[],
) {
  const runId = `translation:${eventId}`;
  return {
    ruleId: "translation",
    workspaceId,
    principalId,
    runId,
    runPrincipal: {
      runId,
      workspaceId,
      principalId,
      automationId: "translation",
      expiresAt: new Date(Date.now() + RUN_TTL_MS).toISOString(),
      allowedOperations: allowed,
      writeOperations: ["translation.run", ...writes],
    },
  };
}

function translationInput(event: TranslateEvent) {
  if (event.sourceTopic !== "graph.batch.committed") return event.payload;
  return { batchRequestId: asRecord(event.payload)?.["requestId"] };
}

function schemaKind(payload: TranslateEvent["payload"], prefixes: readonly string[]) {
  if (!payload || typeof payload !== "object" || !("entityType" in payload)) return undefined;
  const kind = payload.entityType;
  return typeof kind === "string" && prefixes.includes(kind) ? kind : undefined;
}

function includesDeclaredField(result: object | undefined, fields: readonly string[]) {
  if (!result || typeof result !== "object" || !("translatableFields" in result)) return false;
  const declared = result.translatableFields;
  return Array.isArray(declared) && fields.some((field) => declared.includes(field));
}

export function translationEligibility(host: Host, prefixes: readonly string[]) {
  const create: NonNullable<Parameters<typeof createQueuedAutomation>[5]> =
    (scoped) => async (event, fields, signal) => {
      const access = triggerAccess(host, event);
      const kind = schemaKind(event.payload, prefixes);
      if (!access || !kind || !fields.length) return false;
      const name = `${kind}.schema`;
      const revoked = new AbortController();
      const result = await scoped.invoke(
        translationAuthority(access.workspaceId, access.principalId, event.id, [name], []),
        access.permissions,
        name,
        {},
        signal,
        () => {
          revoked.abort();
        },
      );
      return !revoked.signal.aborted && includesDeclaredField(record(result), fields);
    };
  return create;
}

export function createTranslationTrigger(host: Host, entityPrefixes: readonly string[]): TranslateFn {
  const reads = [
    "workspace.translation-settings",
    ...entityPrefixes.flatMap((prefix) => [`${prefix}.schema`, `${prefix}.translation.read`]),
  ];
  const writes = entityPrefixes.map((prefix) => `${prefix}.translation.write`);
  const allowed = ["translation.run", ...writes, ...reads];
  return async (event, signal, scoped) => {
    const access = triggerAccess(host, event);
    if (!access) return "skipped";
    const revoked = new AbortController();
    const authority = {
      ...translationAuthority(access.workspaceId, access.principalId, event.id, allowed, writes),
      audit: {
        actor: { kind: "automation" as const, id: "translation", name: "Translation" },
        via: "automation:event" as const,
        ...(event.cause && { causedBy: event.cause }),
      },
    };
    const combined = AbortSignal.any([signal, AbortSignal.timeout(RUN_TTL_MS)]);
    try {
      const result = await scoped.invoke(
        authority,
        access.permissions,
        "translation.run",
        translationInput(event),
        combined,
        () => {
          revoked.abort();
        },
      );
      return statusOf(record(result), revoked.signal.aborted, signal.aborted);
    } catch (error) {
      return failureStatus(error instanceof Error ? error : undefined, revoked.signal.aborted, signal.aborted);
    }
  };
}

function reportedStatus(receipt: object) {
  const value = "value" in receipt ? receipt.value : undefined;
  return value && typeof value === "object" && "status" in value ? value.status : undefined;
}

function committedStatus(receipt: object): Status {
  const status = reportedStatus(receipt);
  return status === "failed" || status === "partial" || status === "cancelled" || status === "skipped"
    ? status
    : "completed";
}

const stopStatus = (revoked: boolean, aborted: boolean) => (revoked ? "revoked" : aborted ? "cancelled" : undefined);
export function statusOf(receipt: object | null | undefined, revoked: boolean, aborted: boolean): Status {
  const stopped = stopStatus(revoked, aborted);
  const outcome = receipt && "outcome" in receipt ? receipt.outcome : undefined;
  if (outcome === "unknown") return "unknown";
  if (stopped) return stopped;
  if (outcome === "committed" && receipt) return committedStatus(receipt);
  return outcome === "rolled_back" ? "failed" : "completed";
}
export function failureStatus(error: Error | undefined, revoked: boolean, aborted: boolean): Status {
  if (revoked) return "revoked";
  if (aborted) return "cancelled";
  return error?.message === "Operation not found" ? "denied" : "failed";
}
export type FillSourceContract = {
  readonly connected?: boolean;
  readonly sourceRootConfigured?: boolean;
};
type JsonFields = Readonly<Record<string, JsonValue>>;
const nonBlank = (value: JsonValue | undefined): boolean => typeof value === "string" && value.trim().length > 0;
const isJsonFields = (value: JsonValue | undefined): value is JsonFields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asRecord = (value: JsonValue | undefined): JsonFields | undefined => (isJsonFields(value) ? value : undefined);
const hasSourceRef = (source: JsonFields, contract?: FillSourceContract): boolean => {
  if (contract?.connected) {
    return nonBlank(source.id) || Boolean(contract.sourceRootConfigured && nonBlank(source.revision));
  }
  if (contract?.sourceRootConfigured) return nonBlank(source.revision);
  return nonBlank(source.id) || nonBlank(source.path);
};
function missingFillSourceReason(input: JsonValue | undefined, contract?: FillSourceContract): string | undefined {
  const source = asRecord(asRecord(input)?.source);
  return source && hasSourceRef(source, contract) ? undefined : "Invalid input: missing source";
}
type FailureContext = {
  readonly operation?: string;
  readonly input?: JsonValue | undefined;
  readonly fillSource?: FillSourceContract;
};
function describeFailure(message: string, context?: FailureContext): string | undefined {
  if (message === "Invalid input" && context?.operation === fillWorkflow.operation)
    return missingFillSourceReason(context.input, context.fillSource) ?? message;
  return message || undefined;
}
export function normalizeAutomationError(error: unknown): Error | string | undefined {
  if (error instanceof Error || typeof error === "string") return error;
  return undefined;
}

export function failureOutcome(
  error: Error | string | undefined,
  revoked: boolean,
  aborted: boolean,
  context?: FailureContext,
): { readonly status: Status; readonly error?: string } {
  const exception = typeof error === "string" ? undefined : error;
  const status = failureStatus(exception, revoked, aborted);
  const raw = error instanceof Error ? error.message.trim() : (error ?? "").trim();
  const message = status === "failed" ? describeFailure(raw, context) : raw || undefined;
  return message ? { status, error: message } : { status };
}
