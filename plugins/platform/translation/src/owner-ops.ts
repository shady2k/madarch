import { type FieldInput, parseRead, parseWrite, type WriteInput } from "./owner-parse.ts";
import {
  checkedFields,
  type Ctx,
  findOverlay,
  findSource,
  type OwnerBackend,
  type OwnerOpSpec,
  overlayRecord,
  readValues,
  schemaFields,
  scopeOf,
  sourceRecord,
} from "./owner-record.ts";
import type { GraphCallContext } from "./call.ts";
import { canonicalLocale, isObj, isStr, type Stored } from "./owner-codec.ts";
import type { MarkStaleOutcome, TranslateRecordOutcome } from "./types.ts";
const ORIGIN_KEYS = ["value", "sourceVersion", "sourceDigest", "sourceLang"] as const;
function keptOrigin(prior: unknown, entry: FieldInput): "ai" | "manual" | undefined {
  if (!isObj(prior)) return undefined;
  const origin = prior["origin"];
  if (origin !== "ai" && origin !== "manual") return undefined;
  return ORIGIN_KEYS.every((key) => prior[key] === entry[key]) ? origin : undefined;
}
function writeFields(
  input: WriteInput,
  origin: "ai" | "manual",
  now: string,
  previous: Readonly<Record<string, unknown>>,
): Record<string, Stored> {
  return Object.fromEntries(
    Object.entries(input.fields).map(([field, entry]: [string, FieldInput]) => [
      field,
      {
        lang: input.locale,
        value: entry.value,
        sourceVersion: entry.sourceVersion,
        sourceDigest: entry.sourceDigest,
        status: entry.status,
        origin: keptOrigin(previous[field], entry) ?? origin,
        updatedAt: now,
        ...(entry.sourceLang ? { sourceLang: entry.sourceLang } : {}),
      },
    ]),
  );
}
async function write(raw: unknown, context: Ctx, prefix: string, backend: OwnerBackend) {
  const input = parseWrite(raw);
  const schema = await schemaFields(prefix, context);
  checkedFields(schema, input);
  const scope = scopeOf(context);
  const values = await readValues(backend, context, [`overlay:${input.id}:${input.locale}`]);
  const prior = findOverlay(values, input.id, input.locale);
  const previous = isObj(prior) && isObj(prior["fields"]) ? prior["fields"] : {};
  const f = writeFields(input, context.runPrincipal ? "ai" : "manual", new Date().toISOString(), previous);
  return backend.apply(scope, input.requestId, [], context.signal, {
    id: input.id,
    entityType: prefix,
    overlay: { l: input.locale, s: input.expectedSourceVersion, r: input.expectedOverlayRevision, f },
  });
}
function baseSpec(prefix: string, mode: "read" | "write", description: string) {
  return {
    name: `${prefix}.translation.${mode}`,
    description,
    permission: `${prefix}.${mode}`,
    entityKind: prefix,
    mode,
  };
}
function readSpec(prefix: string, backend: OwnerBackend): OwnerOpSpec {
  return {
    ...baseSpec(prefix, "read", `Read ${prefix} source fields or overlay for a locale`),
    inputSchema: { parse: parseRead },
    inputDescription: "Object with id and optional locale (BCP 47); source record is returned without locale",
    inputExample: { id: "entity-id", locale: "ru" },
    handler: async (raw, context) => {
      const { id, locale } = parseRead(raw);
      const schema = await schemaFields(prefix, context);
      const ids = locale ? [`node:${id}`, `overlay:${id}:${locale}`] : [`node:${id}`];
      const values = await readValues(backend, context, ids);
      const node = findSource(values, prefix, id);
      const source = sourceRecord(prefix, id, node, schema);
      if (!locale) return source ?? null;
      if (!node || !source) return null;
      return overlayRecord(id, locale, findOverlay(values, id, locale)) ?? null;
    },
  };
}
function writeSpec(prefix: string, backend: OwnerBackend): OwnerOpSpec {
  return {
    ...baseSpec(prefix, "write", `Write ${prefix} translation fields through the graph owner`),
    inputSchema: { parse: parseWrite },
    inputDescription: "Object with id, locale, requestId, expectedSourceVersion, expectedOverlayRevision, fields",
    inputExample: {
      id: "e",
      locale: "ru",
      requestId: "r",
      expectedSourceVersion: 1,
      expectedOverlayRevision: 0,
      fields: {},
    },
    handler: (raw, context) => write(raw, context, prefix, backend),
  };
}
export function createOwnerTranslationOps(prefix: string, backend: OwnerBackend): readonly OwnerOpSpec[] {
  return [readSpec(prefix, backend), writeSpec(prefix, backend)];
}

const RUN_KEYS = new Set(["id", "entityId", "entityType", "kind", "version", "revokedAt", "deleted"]);
const PREFIX = /^[a-z][a-z0-9-]*$/;
type RunInput = { readonly entityType: string; readonly entityId: string; readonly deleted: boolean };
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
async function parseSettings(call: (name: string, input: unknown) => Promise<unknown>): Promise<Settings> {
  const raw = await call("workspace.translation-settings", {});
  if (!isObj(raw) || !isStr(raw["contentLanguage"])) throw new Error("Invalid workspace translation settings");
  const languages = raw["translationLanguages"] ?? [];
  if (!Array.isArray(languages) || !languages.every(isStr)) throw new Error("Invalid workspace translation settings");
  return { contentLanguage: raw["contentLanguage"], translationLanguages: languages.map(canonicalLocale) };
}
function callContext(
  input: RunInput,
  settings: Settings,
  context: Ctx,
  call: (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>,
): GraphCallContext {
  return {
    entityType: input.entityType,
    sourceLang: settings.contentLanguage,
    translationLanguages: settings.translationLanguages,
    principal: context.runPrincipal,
    invoke: call,
    requestId: `translation:${context.runPrincipal?.runId ?? "run"}:${input.entityType}:${input.entityId}`,
    signal: context.signal,
  };
}
function outcomeValue(
  input: RunInput,
  results: readonly TranslateOutcome[],
): { outcome: "committed" | "unknown" | "rolled_back"; value?: unknown } {
  if (results.some((out) => out.status === "unknown")) return { outcome: "unknown" };
  const base = { entityType: input.entityType, entityId: input.entityId, results };
  if (results.some((out) => out.status === "conflict"))
    return { outcome: "rolled_back", value: { status: "partial", ...base } };
  if (results.length > 0 && results.every((out) => out.status === "skipped_ai_disabled"))
    return { outcome: "committed", value: { status: "skipped", reason: "ai_disabled", ...base } };
  if (results.length > 0 && results.every((out) => out.status === "skipped_language"))
    return { outcome: "committed", value: { status: "skipped", reason: "no_languages", ...base } };
  if (results.length > 0 && results.every((out) => out.status === "not_found"))
    return { outcome: "committed", value: { status: "skipped", reason: "not_found", ...base } };
  return { outcome: "committed", value: { status: "completed", ...base } };
}
async function translateAll(
  svc: RunService,
  input: RunInput,
  context: Ctx,
  call: (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>,
) {
  const settings = await parseSettings(call);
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
    const out = await svc.translateRecord({ entityId: input.entityId, targetLang }, context.signal, ctx);
    results.push(out);
  }
  return outcomeValue(input, results);
}
export function createTranslationRunOp(svc: RunService): OwnerOpSpec {
  return {
    name: "translation.run",
    description: "Translate an entity record for all configured target languages after a change event",
    permission: "translation.write",
    entityKind: "translation",
    mode: "write",
    inputSchema: { parse: parseRun },
    inputDescription: "Event target with entityType and id (or entityId); scoped run authority required",
    inputExample: { entityType: "document", id: "node:doc-1", kind: "entity.updated", version: 2 },
    handler: async (raw, context) => {
      const input = parseRun(raw);
      if (!context.scopedInvoke || !context.runPrincipal) throw new Error("Operation not found");
      const scoped = context.scopedInvoke;
      const summary = { entityType: input.entityType, entityId: input.entityId };
      if (input.deleted)
        return { outcome: "committed", value: { status: "skipped", reason: "deleted", ...summary, results: [] } };
      const call = (name: string, value: unknown, signal?: AbortSignal) =>
        scoped(name, value, signal ?? context.signal);
      return translateAll(svc, input, context, call);
    },
  };
}
