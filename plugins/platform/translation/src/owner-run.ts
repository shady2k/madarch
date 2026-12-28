import type { GraphCallContext } from "./call.ts";
import { canonicalLocale, isObj, isStr } from "./owner-codec.ts";
import { parseTranslationSettings } from "./owner-settings.ts";
import type { Ctx, OwnerBackend, OwnerOpSpec } from "./owner-record.ts";
import { sourceLanguage } from "./digest.ts";
import { translationRunSchema } from "./translation.operation-schemas.ts";
import type { MarkStaleOutcome, TranslateRecordOutcome } from "./types.ts";

const RUN_KEYS = new Set(["id", "entityId", "entityType", "kind", "version", "revokedAt", "deleted"]);
const PREFIX = /^[a-z][a-z0-9-]*$/;
const SKIPPED: Readonly<Record<string, string>> = {
  skipped_ai_disabled: "ai_disabled",
  skipped_language: "no_languages",
  not_found: "not_found",
};
type RunInput = {
  readonly entityType: string;
  readonly entityId: string;
  readonly deleted: boolean;
  readonly sourceVersion?: number;
};
type Settings = { readonly contentLanguage: string; readonly translationLanguages: readonly string[] };
type RunService = {
  translateRecord(
    input: { readonly entityId: string; readonly targetLang: string },
    signal: AbortSignal | undefined,
    context: GraphCallContext,
  ): Promise<TranslateRecordOutcome>;
  markStale(entityId: string, langs: readonly string[], context: GraphCallContext): Promise<MarkStaleOutcome>;
};
type TranslateOutcome = { readonly status: string; readonly reason?: string };
type Call = (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;

function parseRunObject(raw: unknown): Record<string, unknown> {
  if (!isObj(raw)) throw new Error("Expected run input object");
  const unexpected = Object.keys(raw).find((key) => !RUN_KEYS.has(key));
  if (unexpected) throw new Error(`Unexpected run field: ${unexpected}`);
  return raw;
}
function parseRunType(raw: Record<string, unknown>): string {
  const entityType = raw["entityType"];
  if (!isStr(entityType) || !PREFIX.test(entityType)) throw new Error("Invalid translation event target");
  return entityType;
}
function parseRunId(raw: Record<string, unknown>): string {
  const rawId = raw["entityId"] ?? raw["id"];
  if (!isStr(rawId)) throw new Error("Invalid translation event target");
  const entityId = rawId.startsWith("node:") ? rawId.slice(5) : rawId;
  if (!entityId || entityId.startsWith("overlay:")) throw new Error("Invalid translation event target");
  return entityId;
}
function parseRun(raw: unknown): RunInput {
  const value = parseRunObject(raw);
  return {
    entityType: parseRunType(value),
    entityId: parseRunId(value),
    deleted: value["deleted"] === true || value["revokedAt"] !== undefined,
  };
}
async function settingsFor(call: Call): Promise<Settings> {
  const parsed = parseTranslationSettings(await call("workspace.translation-settings", {}));
  return {
    contentLanguage: sourceLanguage(parsed.contentLanguage),
    translationLanguages: parsed.translationLanguages.map(canonicalLocale),
  };
}
function callContext(input: RunInput, settings: Settings, context: Ctx, call: Call): GraphCallContext {
  return {
    entityType: input.entityType,
    sourceLang: settings.contentLanguage,
    translationLanguages: settings.translationLanguages,
    ...(context.runPrincipal ? { principal: context.runPrincipal } : {}),
    invoke: call,
    requestId: `translation:${context.runPrincipal?.runId ?? "run"}:${input.entityType}:${input.entityId}`,
    signal: context.signal,
    ...(input.sourceVersion === undefined ? {} : { sourceVersion: input.sourceVersion }),
  };
}
function outcomeValue(input: RunInput, results: readonly TranslateOutcome[]) {
  if (results.some((out) => out.status === "unknown")) return { outcome: "unknown" as const };
  const base = { entityType: input.entityType, entityId: input.entityId, results };
  if (results.some((out) => out.status === "conflict"))
    return { outcome: "rolled_back" as const, value: { status: "partial", ...base } };
  const first = results[0]?.status;
  const reason = first ? SKIPPED[first] : undefined;
  if (results.length > 0 && reason && results.every((out) => out.status === first))
    return { outcome: "committed" as const, value: { status: "skipped", reason, ...base } };
  return { outcome: "committed" as const, value: { status: "completed", ...base } };
}
async function translateAll(svc: RunService, input: RunInput, context: Ctx, call: Call) {
  const settings = await settingsFor(call);
  if (settings.translationLanguages.length === 0)
    return {
      outcome: "committed" as const,
      value: {
        status: "skipped",
        reason: "no_languages",
        entityType: input.entityType,
        entityId: input.entityId,
        results: [],
      },
    };
  const ctx = callContext(input, settings, context, call);
  await svc.markStale(input.entityId, settings.translationLanguages, ctx);
  const results: TranslateOutcome[] = [];
  for (const targetLang of settings.translationLanguages) {
    context.signal.throwIfAborted();
    results.push(await svc.translateRecord({ entityId: input.entityId, targetLang }, context.signal, ctx));
  }
  return outcomeValue(input, results);
}
function batchReference(raw: unknown) {
  return isObj(raw) && isStr(raw["batchRequestId"]) ? raw["batchRequestId"] : undefined;
}
async function translateBatch(
  svc: RunService,
  backend: OwnerBackend | undefined,
  requestId: string,
  context: Ctx,
  call: Call,
) {
  if (!backend?.listBatchTranslationTargets || !backend.batchTranslationOffset || !backend.checkpointBatchTranslation) {
    throw new Error("Batch translation progress unavailable");
  }
  const scope = { graphId: context.workspaceId, subject: context.principal.id, revision: context.revision };
  let offset: number | undefined = await backend.batchTranslationOffset(scope, requestId, context.signal);
  while (offset !== undefined) {
    context.signal.throwIfAborted();
    const page = await backend.listBatchTranslationTargets(scope, requestId, offset, 100, context.signal);
    let next = offset;
    for (const target of page.items) {
      const input = {
        entityId: target.id,
        entityType: target.entityType,
        deleted: false,
        sourceVersion: target.version,
      };
      const result = await translateAll(svc, input, context, call);
      if (result.outcome !== "committed") throw new Error("Batch translation target did not commit");
      await backend.checkpointBatchTranslation(scope, requestId, ++next, context.signal);
    }
    offset = page.nextOffset;
  }
  return { outcome: "committed" as const, value: { status: "completed" } };
}
export function createTranslationRunOp(svc: RunService, backend?: OwnerBackend): OwnerOpSpec {
  return {
    name: "translation.run",
    description: "Translate an entity record for all configured target languages after a change event",
    locales: { en: { title: "Run translation" }, ru: { title: "Запуск перевода" } },
    permission: "translation.write",
    entityKind: "translation",
    mode: "write",
    inputSchema: translationRunSchema,
    validate: (raw) => {
      if (batchReference(raw)) {
        if (!isObj(raw) || Object.hasOwn(raw, "entityType")) return false;
      } else {
        parseRun(raw);
      }
      return true;
    },
    inputDescription: "Event target with entityType and id (or entityId); scoped run authority required",
    inputExample: { entityType: "document", id: "node:doc-1", kind: "entity.updated", version: 2 },
    handler: async (raw, context) => {
      if (!context.scopedInvoke || !context.runPrincipal) throw new Error("Operation not found");
      const scoped = context.scopedInvoke;
      const call: Call = (name, value, signal) => scoped(name, value, signal ?? context.signal);
      const requestId = batchReference(raw);
      if (requestId) return translateBatch(svc, backend, requestId, context, call);
      const input = parseRun(raw);
      const summary = { entityType: input.entityType, entityId: input.entityId };
      if (input.deleted)
        return { outcome: "committed", value: { status: "skipped", reason: "deleted", ...summary, results: [] } };
      return translateAll(svc, input, context, call);
    },
  };
}
