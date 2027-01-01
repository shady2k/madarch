import { graphRow, type GraphRow, type GraphValue } from "@madarch/contract-graph";
import type { GraphCallContext, OperationCatalog } from "./call.ts";
import { canonicalLocale, isInt, isObj, isStr, overlayFromOutcome, parseOverlay, parseSource } from "./owner-codec.ts";
import type { FieldInput, WriteInput } from "./owner-parse.ts";
import { settingsOf } from "./owner-settings.ts";
import type {
  EntityTextRecord,
  EntityTranslationRecord,
  GraphTranslationPort,
  TranslationWriteInput,
  TranslationWriteResult,
} from "./record-types.ts";

type ReadRequest = ReturnType<typeof import("./owner-parse.ts").parseRead>;
type OwnerRequest = ReadRequest | Readonly<Record<string, never>> | WriteInput;
const NOT_FOUND = "Operation not found";
const READ = ".translation.read";
const WRITE = ".translation.write";

function prefixList(context?: GraphCallContext): string[] {
  if (context?.entityType) return [context.entityType];
  const names = context?.operations?.list() ?? [];
  return [...new Set(names.filter((n) => n.endsWith(READ)))].map((n) => n.slice(0, -READ.length));
}
function invokeFor(context?: GraphCallContext, catalog?: OperationCatalog) {
  if (context?.invoke) return context.invoke;
  if (!catalog) throw new Error(NOT_FOUND);
  return (name: string, input: OwnerRequest, signal?: AbortSignal) => catalog.invoke(name, input, signal);
}
const invokeChecked = (name: string, input: OwnerRequest, context?: GraphCallContext, catalog?: OperationCatalog) =>
  invokeFor(context, catalog)(name, input, context?.signal);

async function attemptRead(prefix: string, input: ReadRequest, context?: GraphCallContext, catalog?: OperationCatalog) {
  try {
    return { value: await invokeChecked(`${prefix}${READ}`, input, context, catalog) };
  } catch (error) {
    if (!(error instanceof Error) || error.message !== NOT_FOUND) throw error;
    return { error };
  }
}
async function invokeRead(input: ReadRequest, context?: GraphCallContext, catalog?: OperationCatalog) {
  let last: Error | undefined;
  let ok = false;
  for (const prefix of prefixList(context)) {
    const attempt = await attemptRead(prefix, input, context, catalog);
    if (attempt.error) {
      last = attempt.error;
      continue;
    }
    ok = true;
    if (context?.entityType || attempt.value != null) return { prefix, value: attempt.value };
  }
  if (!ok && last) throw last;
  return undefined;
}

async function readRecord(entityId: string, context?: GraphCallContext): Promise<EntityTextRecord | undefined> {
  const catalog = context?.operations;
  const found = await invokeRead({ id: entityId }, context, catalog);
  if (!found || found.value == null) return undefined;
  const record = parseSource(graphRow.parse(found.value), entityId);
  const settings = await settingsOf(
    context,
    async () => graphRow.safeParse(await invokeChecked("workspace.translation-settings", {}, context, catalog)).data,
  );
  return { ...record, sourceLang: settings.sourceLang, translationLanguages: settings.translationLanguages };
}
async function readTranslations(
  entityId: string,
  rawLang: string,
  context?: GraphCallContext,
): Promise<EntityTranslationRecord | undefined> {
  const lang = canonicalLocale(rawLang);
  const found = await invokeRead({ id: entityId, locale: lang }, context, context?.operations);
  if (!found || found.value == null) return undefined;
  return parseOverlay(graphRow.parse(found.value), entityId, lang);
}

function writeFields(input: TranslationWriteInput): Record<string, FieldInput> {
  const entries = Object.entries(input.fields).map(([field, entry]): [string, FieldInput] => [
    field,
    {
      value: entry.value,
      sourceVersion: entry.sourceVersion,
      sourceDigest: entry.sourceDigest,
      status: entry.status,
      ...(entry.sourceLang ? { sourceLang: entry.sourceLang } : {}),
    },
  ]);
  return Object.fromEntries(entries);
}
function sourceVersionOf(input: TranslationWriteInput, context?: GraphCallContext): number {
  if (context?.sourceVersion !== undefined && isInt(context.sourceVersion) && context.sourceVersion >= 1)
    return context.sourceVersion;
  const versions = Object.values(input.fields).map((entry) => entry.sourceVersion);
  const first = versions[0];
  if (first === undefined || !versions.every((version) => version === first))
    throw new Error("Missing expected source version");
  return first;
}
function committedOutcome(value: GraphRow): TranslationWriteResult {
  const wrapped = "value" in value ? value.value : undefined;
  const entity = isObj(wrapped) ? wrapped["entity"] : undefined;
  const revision = isObj(entity) ? entity["revision"] : undefined;
  if (!isInt(revision)) throw new Error("Invalid owner overlay outcome");
  return { applied: true, revision };
}
function mapOutcome(value: GraphValue | undefined, entityId: string, lang: string): TranslationWriteResult {
  if (!isObj(value)) return { applied: false, reason: "unknown" };
  const outcome = value["outcome"];
  if (outcome === "committed") return committedOutcome(value);
  if (outcome !== "rolled_back") return { applied: false, reason: "unknown" };
  const conflict = value["conflict"];
  if (conflict === "overlay") {
    const current = overlayFromOutcome(value["value"], entityId, lang);
    return current ? { applied: false, reason: "overlay", current } : { applied: false, reason: "unknown" };
  }
  return { applied: false, reason: isStr(conflict) ? conflict : "rejected" };
}

function requestIdOf(input: TranslationWriteInput, context?: GraphCallContext): string {
  return input.requestId ? input.requestId : context && context.requestId ? context.requestId : crypto.randomUUID();
}
async function ownerPrefix(
  id: string,
  context: GraphCallContext | undefined,
  catalog: OperationCatalog | undefined,
): Promise<string | undefined> {
  if (context && context.entityType) return context.entityType;
  const found = await invokeRead({ id }, context, catalog);
  return found ? found.prefix : undefined;
}
async function writeTranslations(
  input: TranslationWriteInput,
  context?: GraphCallContext,
): Promise<TranslationWriteResult> {
  const catalog = context ? context.operations : undefined;
  const lang = canonicalLocale(input.lang);
  const prefix = await ownerPrefix(input.entityId, context, catalog);
  if (!prefix) throw new Error(NOT_FOUND);
  const request = {
    id: input.entityId,
    locale: lang,
    requestId: requestIdOf(input, context),
    expectedSourceVersion: sourceVersionOf(input, context),
    expectedOverlayRevision: input.expectedRevision,
    fields: writeFields(input),
  };
  const outcome = await invokeChecked(`${prefix}${WRITE}`, request, context, catalog);
  const parsed = graphRow.safeParse(outcome);
  return mapOutcome(parsed.data, input.entityId, lang);
}

export function createOwnerGraphPort(lookup: () => OperationCatalog | undefined): GraphTranslationPort {
  const withCatalog = (context?: GraphCallContext): GraphCallContext | undefined => {
    if (context?.operations) return context;
    const catalog = lookup();
    return catalog ? { ...context, operations: catalog } : context;
  };
  return {
    readRecord: (entityId, context) => readRecord(entityId, withCatalog(context)),
    readTranslations: (entityId, lang, context) => readTranslations(entityId, lang, withCatalog(context)),
    writeTranslations: (input, context) => writeTranslations(input, withCatalog(context)),
  };
}
