import type { GraphCallContext } from "./call.ts";
import { canonicalizeLocale, sha256Hex, sourceLanguage } from "./digest.ts";
import { isTranslatableField } from "./field-guard.ts";
import { currentFields, currentRevision, rejectionReason } from "./graph-cas.ts";
import type { EntityTextRecord, EntityTranslationRecord, FieldTranslation, GraphTranslationPort } from "./types.ts";
import type { LocaleTag, ManualEditInput, MarkStaleOutcome, ResolvedRecord } from "./types.ts";
const MAX_CAS_ATTEMPTS = 4;
const allowsLanguage = (configured: readonly string[] | undefined, lang: string) =>
  configured === undefined || configured.some((tag) => canonicalizeLocale(tag) === lang);

interface GraphStateDeps {
  readonly graph?: GraphTranslationPort;
  readonly now: () => string;
}
type StaleUpdate = { fields: Record<string, FieldTranslation>; marked: string[]; changed: boolean };
export function requireGraphPort(deps: GraphStateDeps): GraphTranslationPort {
  if (!deps.graph) throw new Error("Graph translation port is not configured");
  return deps.graph;
}
async function computeStaleUpdate(record: EntityTextRecord, existing: EntityTranslationRecord): Promise<StaleUpdate> {
  const fields: Record<string, FieldTranslation> = {};
  const marked: string[] = [];
  let changed = false;
  const sourceLang = sourceLanguage(record.sourceLang);
  for (const [field, entry] of Object.entries(existing.fields)) {
    const currentValue = record.fields[field];
    if (!Object.hasOwn(record.fields, field) || typeof currentValue !== "string") {
      changed = true;
      continue;
    }
    const langChanged = Boolean(entry.sourceLang && sourceLanguage(entry.sourceLang) !== sourceLang);
    const digestChanged = (await sha256Hex(currentValue)) !== entry.sourceDigest;
    if ((digestChanged || langChanged) && entry.status !== "stale") {
      fields[field] = { ...entry, status: "stale" };
      marked.push(field);
      changed = true;
      continue;
    }
    fields[field] = entry;
  }
  return { fields, marked, changed };
}
async function markLangStale(
  graph: GraphTranslationPort,
  record: EntityTextRecord,
  lang: LocaleTag,
  context?: GraphCallContext,
): Promise<string[]> {
  let current = await graph.readTranslations(record.entityId, lang, context);
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    if (!current) return [];
    const next = await computeStaleUpdate(record, current);
    if (!next.changed) return [];
    const res = await graph.writeTranslations(
      {
        entityId: record.entityId,
        lang,
        fields: next.fields,
        expectedRevision: current.revision,
        ...(context?.requestId ? { requestId: context.requestId } : {}),
      },
      { ...context, sourceVersion: record.sourceVersion },
    );
    if (res.applied) return next.marked;
    const reason = res.reason ?? "overlay";
    if (reason !== "overlay" || !res.current)
      throw new Error(`Concurrent translation write conflict while marking stale: ${record.entityId} (${reason})`);
    current = res.current;
  }
  throw new Error(`Concurrent translation write conflict while marking stale: ${record.entityId}`);
}
export async function markEntityStale(
  deps: GraphStateDeps,
  entityId: string,
  langs: readonly LocaleTag[],
  context?: GraphCallContext,
): Promise<MarkStaleOutcome> {
  const graph = requireGraphPort(deps);
  const record = await graph.readRecord(entityId, context);
  if (!record) return { entityId, markedByLang: {} };
  const markedByLang: Record<string, readonly string[]> = {};
  for (const rawLang of langs) {
    const lang = canonicalizeLocale(rawLang);
    const marked = await markLangStale(graph, record, lang, context);
    if (marked.length > 0) markedByLang[lang] = marked;
  }
  return { entityId, markedByLang };
}
async function writeManualEntryWithCas(
  graph: GraphTranslationPort,
  entityId: string,
  lang: LocaleTag,
  field: string,
  entry: FieldTranslation,
  context?: GraphCallContext,
): Promise<FieldTranslation> {
  let current = await graph.readTranslations(entityId, lang, context);
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const res = await graph.writeTranslations(
      {
        entityId,
        lang,
        fields: { ...currentFields(current), [field]: entry },
        expectedRevision: currentRevision(current),
        ...(context?.requestId ? { requestId: context.requestId } : {}),
      },
      { ...context, sourceVersion: entry.sourceVersion },
    );
    if (res.applied) return entry;
    const reason = rejectionReason(res);
    if (reason) throw new Error(`Manual edit rejected: ${reason} while saving ${entityId}`);
    if (!res.current) throw new Error(`Manual edit rejected: overlay while saving ${entityId}`);
    current = res.current;
  }
  throw new Error(`Concurrent translation write conflict while saving manual edit: ${entityId}`);
}

export async function saveManualFieldEdit(
  deps: GraphStateDeps,
  input: ManualEditInput,
  context?: GraphCallContext,
): Promise<FieldTranslation> {
  const graph = requireGraphPort(deps);
  const lang = canonicalizeLocale(input.targetLang);
  const record = await graph.readRecord(input.entityId, context);
  if (!record) throw new Error(`Entity record not found: ${input.entityId}`);
  const sourceValue = record.fields[input.field];
  if (!isTranslatableField(input.field, sourceValue, record.translatableFields, input.fieldPolicy)) {
    throw new Error(`Field is not translatable: ${input.field}`);
  }
  const entry: FieldTranslation = {
    lang,
    value: input.value,
    sourceVersion: record.sourceVersion,
    sourceDigest: await sha256Hex(sourceValue),
    status: "fresh",
    origin: "manual",
    updatedAt: deps.now(),
    sourceLang: sourceLanguage(record.sourceLang),
  };
  return writeManualEntryWithCas(graph, input.entityId, lang, input.field, entry, context);
}

async function staleEntry(entry: FieldTranslation, source: string, sourceLang: string) {
  const digest = await sha256Hex(source);
  const stale =
    entry.status === "stale" ||
    (entry.sourceLang !== undefined && sourceLanguage(entry.sourceLang) !== sourceLang) ||
    entry.sourceDigest !== digest;
  return { entry: stale ? { ...entry, status: "stale" as const } : entry, stale };
}

async function resolveFields(record: EntityTextRecord, entries: Readonly<Record<string, FieldTranslation>>) {
  const sourceLang = sourceLanguage(record.sourceLang);
  const translations: Record<string, FieldTranslation> = {};
  const fields: Record<string, unknown> = { ...record.fields };
  const staleFields: string[] = [];
  for (const [field, entry] of Object.entries(entries)) {
    const original = record.fields[field];
    if (
      !Object.hasOwn(record.fields, field) ||
      typeof original !== "string" ||
      !isTranslatableField(field, original, record.translatableFields)
    )
      continue;
    const resolved = await staleEntry(entry, original, sourceLang);
    translations[field] = resolved.entry;
    if (resolved.stale) staleFields.push(field);
    else fields[field] = entry.value;
  }
  return { translations, fields, staleFields };
}

export async function readEntityForLang(
  deps: GraphStateDeps,
  entityId: string,
  targetLang: LocaleTag,
  context?: GraphCallContext,
): Promise<ResolvedRecord | undefined> {
  const graph = requireGraphPort(deps);
  const lang = canonicalizeLocale(targetLang);
  const record = await graph.readRecord(entityId, context);
  if (!record) return undefined;
  const sourceLang = sourceLanguage(record.sourceLang);
  const configured = context?.translationLanguages ?? record.translationLanguages;
  const allowed = lang !== sourceLang && allowsLanguage(configured, lang);
  const existing = allowed ? await graph.readTranslations(entityId, lang, context) : undefined;
  const resolved = await resolveFields(record, existing?.fields ?? {});
  const status =
    resolved.staleFields.length > 0 ? "stale" : Object.keys(resolved.translations).length > 0 ? "fresh" : "source";
  return {
    entityId,
    sourceLang,
    targetLang: lang,
    sourceVersion: record.sourceVersion,
    status,
    ...resolved,
  };
}
