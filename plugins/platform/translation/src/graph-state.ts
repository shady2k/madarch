import type { GraphCallContext } from "./call.ts";
import { canonicalizeLocale, sha256Hex, sourceLanguage } from "./digest.ts";
import { isTranslatableField } from "./field-guard.ts";
import { resolveFields } from "./graph-resolve.ts";
import { markAllStale } from "./graph-stale.ts";
import { currentFields, currentRevision, rejectionReason } from "./graph-cas.ts";
import type { FieldTranslation, GraphTranslationPort } from "./types.ts";
import type { LocaleTag, ManualEditInput, MarkStaleOutcome, ResolvedRecord } from "./types.ts";
const MAX_CAS_ATTEMPTS = 4;

const allowsLanguage = (configured: readonly string[] | undefined, lang: string) =>
  configured === undefined || configured.some((tag) => canonicalizeLocale(tag) === lang);

interface GraphStateDeps {
  readonly graph?: GraphTranslationPort;
  readonly now: () => string;
}
export function requireGraphPort(deps: GraphStateDeps): GraphTranslationPort {
  if (!deps.graph) throw new Error("Graph translation port is not configured");
  return deps.graph;
}
export async function markEntityStale(
  deps: GraphStateDeps,
  entityId: string,
  langs: readonly LocaleTag[],
  context?: GraphCallContext,
): Promise<MarkStaleOutcome> {
  const graph = requireGraphPort(deps);
  const record = await graph.readRecord(entityId, context);
  if (!record || (context?.sourceVersion !== undefined && record.sourceVersion !== context.sourceVersion))
    return { entityId, markedByLang: {} };
  return { entityId, markedByLang: await markAllStale(graph, record, langs, context) };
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

const readStatus = (staleFields: readonly string[], translations: Readonly<Record<string, FieldTranslation>>) =>
  staleFields.length > 0 ? "stale" : Object.keys(translations).length > 0 ? "fresh" : "source";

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
  return {
    entityId,
    sourceLang,
    targetLang: lang,
    sourceVersion: record.sourceVersion,
    status: readStatus(resolved.staleFields, resolved.translations),
    ...resolved,
  };
}
