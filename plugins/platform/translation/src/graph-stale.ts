import type { GraphCallContext } from "./call.ts";
import { canonicalizeLocale, sha256Hex, sourceLanguage } from "./digest.ts";
import type { EntityTextRecord, EntityTranslationRecord, FieldTranslation, GraphTranslationPort } from "./types.ts";
import type { LocaleTag } from "./types.ts";

const MAX_CAS_ATTEMPTS = 4;
type StaleUpdate = { fields: Record<string, FieldTranslation>; marked: string[]; changed: boolean };
type StaleAttempt =
  | { readonly applied: true; readonly marked: string[] }
  | { readonly applied: false; readonly current?: EntityTranslationRecord };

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

async function writeStaleAttempt(
  graph: GraphTranslationPort,
  record: EntityTextRecord,
  lang: LocaleTag,
  current: EntityTranslationRecord,
  context?: GraphCallContext,
): Promise<StaleAttempt> {
  const next = await computeStaleUpdate(record, current);
  if (!next.changed) return { applied: true, marked: [] };
  const res = await graph.writeTranslations(
    {
      entityId: record.entityId,
      lang,
      fields: next.fields,
      expectedRevision: current.revision,
      ...(context?.requestId ? { requestId: `${context.requestId}:stale:${lang}` } : {}),
    },
    { ...context, sourceVersion: record.sourceVersion },
  );
  if (res.applied) return { applied: true, marked: next.marked };
  const reason = res.reason ?? "overlay";
  if (reason !== "overlay" || !res.current)
    throw new Error(`Concurrent translation write conflict while marking stale: ${record.entityId} (${reason})`);
  return { applied: false, current: res.current };
}

export async function markLangStale(
  graph: GraphTranslationPort,
  record: EntityTextRecord,
  lang: LocaleTag,
  context?: GraphCallContext,
): Promise<string[]> {
  let current = await graph.readTranslations(record.entityId, lang, context);
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
    if (!current) return [];
    const result = await writeStaleAttempt(graph, record, lang, current, context);
    if (result.applied) return result.marked;
    current = result.current;
  }
  throw new Error(`Concurrent translation write conflict while marking stale: ${record.entityId}`);
}

export async function markAllStale(
  graph: GraphTranslationPort,
  record: EntityTextRecord,
  langs: readonly LocaleTag[],
  context?: GraphCallContext,
): Promise<Record<string, readonly string[]>> {
  const markedByLang: Record<string, readonly string[]> = {};
  for (const rawLang of langs) {
    const lang = canonicalizeLocale(rawLang);
    const marked = await markLangStale(graph, record, lang, context);
    if (marked.length > 0) markedByLang[lang] = marked;
  }
  return markedByLang;
}
