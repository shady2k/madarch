import { canonicalizeLocale, sha256Hex } from "./digest.ts";
import { isTranslatableField } from "./field-guard.ts";
import type {
  EntityTextRecord,
  EntityTranslationRecord,
  FieldTranslation,
  GraphTranslationPort,
  LocaleTag,
  ManualEditInput,
  MarkStaleOutcome,
  ResolvedRecord,
} from "./types.ts";

const MAX_CAS_ATTEMPTS = 4;

interface GraphStateDeps {
  readonly graph?: GraphTranslationPort;
  readonly now: () => string;
}

export function requireGraphPort(deps: GraphStateDeps): GraphTranslationPort {
  if (!deps.graph) throw new Error("Graph translation port is not configured");
  return deps.graph;
}

async function computeStaleUpdate(
  record: EntityTextRecord,
  existing: EntityTranslationRecord,
): Promise<{ fields: Record<string, FieldTranslation>; marked: string[]; changed: boolean }> {
  const fields: Record<string, FieldTranslation> = {};
  const marked: string[] = [];
  let changed = false;
  for (const [field, entry] of Object.entries(existing.fields)) {
    const currentValue = record.fields[field];
    if (!Object.hasOwn(record.fields, field) || typeof currentValue !== "string") {
      changed = true;
      continue;
    }
    const digestChanged = (await sha256Hex(currentValue)) !== entry.sourceDigest;
    if (digestChanged && entry.status !== "stale") {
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
): Promise<readonly string[]> {
  let current = await graph.readTranslations(record.entityId, lang);
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    if (!current) return [];
    const next = await computeStaleUpdate(record, current);
    if (!next.changed) return [];
    const res = await graph.writeTranslations({
      entityId: record.entityId,
      lang,
      fields: next.fields,
      expectedRevision: current.revision,
    });
    if (res.applied) return next.marked;
    current = res.current;
  }
  throw new Error(`Concurrent translation write conflict while marking stale: ${record.entityId}`);
}

export async function markEntityStale(
  deps: GraphStateDeps,
  entityId: string,
  langs: readonly LocaleTag[],
): Promise<MarkStaleOutcome> {
  const graph = requireGraphPort(deps);
  const record = await graph.readRecord(entityId);
  if (!record) return { entityId, markedByLang: {} };
  const markedByLang: Record<string, readonly string[]> = {};
  for (const rawLang of langs) {
    const lang = canonicalizeLocale(rawLang);
    const marked = await markLangStale(graph, record, lang);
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
): Promise<FieldTranslation> {
  let current = await graph.readTranslations(entityId, lang);
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    const res = await graph.writeTranslations({
      entityId,
      lang,
      fields: { ...(current?.fields ?? {}), [field]: entry },
      expectedRevision: current?.revision ?? 0,
    });
    if (res.applied) return entry;
    current = res.current;
  }
  throw new Error(`Concurrent translation write conflict while saving manual edit: ${entityId}`);
}

export async function saveManualFieldEdit(deps: GraphStateDeps, input: ManualEditInput): Promise<FieldTranslation> {
  const graph = requireGraphPort(deps);
  const lang = canonicalizeLocale(input.targetLang);
  const record = await graph.readRecord(input.entityId);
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
  };
  return writeManualEntryWithCas(graph, input.entityId, lang, input.field, entry);
}

export async function readEntityForLang(
  deps: GraphStateDeps,
  entityId: string,
  targetLang: LocaleTag,
): Promise<ResolvedRecord | undefined> {
  const graph = requireGraphPort(deps);
  const lang = canonicalizeLocale(targetLang);
  const record = await graph.readRecord(entityId);
  if (!record) return undefined;
  const existing = await graph.readTranslations(entityId, lang);
  const activeTranslations: Record<string, FieldTranslation> = {};
  const mergedFields: Record<string, unknown> = { ...record.fields };
  const staleFields: string[] = [];
  for (const [field, entry] of Object.entries(existing?.fields ?? {})) {
    const original = record.fields[field];
    if (!Object.hasOwn(record.fields, field) || typeof original !== "string") continue;
    activeTranslations[field] = entry;
    mergedFields[field] = entry.value;
    if (entry.status === "stale") staleFields.push(field);
  }
  return {
    entityId,
    sourceLang: canonicalizeLocale(record.sourceLang),
    targetLang: lang,
    sourceVersion: record.sourceVersion,
    fields: mergedFields,
    translations: activeTranslations,
    staleFields,
  };
}
