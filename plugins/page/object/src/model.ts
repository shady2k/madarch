import { lookupLabel, recordTitle } from "@madarch/contract-i18n";
import {
  extractBodyFields,
  extractFieldRules,
  extractSchemaIdentity,
  isJsonValue,
  parseRawBodyItems,
} from "@madarch/contract-object";
import {
  record,
  resolveObjectBinding,
  type JsonValue,
  type ObjectRef,
  type UiBodyItem,
  type UiComponentContext,
  type UiObjectBinding,
  type UiObjectModel,
  type UiObjectSchema,
} from "@madarch/contract-ui";
import { parseRelations } from "./relations.ts";
import { loadObjectTranslation, type ObjectTranslationState } from "./translation.ts";

const resolveTitleField = (idTitle: string | undefined, binding: UiObjectBinding): string =>
  idTitle ?? binding.detail.titleField ?? binding.collection.titleField ?? "title";
const presentationExtras = (pres?: Pick<UiObjectSchema, "selfEmbed" | "layout" | "navigationSourceField">) => ({
  ...(pres?.navigationSourceField ? { navigationSourceField: pres.navigationSourceField } : {}),
  ...(pres?.selfEmbed === true ? { selfEmbed: true as const } : {}),
  ...(pres?.layout !== undefined ? { layout: pres.layout } : {}),
});

const isGroundableKind = (kind: unknown): kind is "field" | "step-list" | "text-list" =>
  kind === "field" || kind === "step-list" || kind === "text-list";

function parseGroundingBlock(entry: unknown) {
  const row = record(entry);
  if (!row || typeof row.field !== "string" || !isGroundableKind(row.kind)) return undefined;
  return { field: row.field, kind: row.kind, ...(row.required === true ? { required: true as const } : {}) };
}

function parseGroundingSchema(raw: unknown): UiObjectSchema["grounding"] {
  const g = record(raw);
  if (!Array.isArray(g?.blocks)) return undefined;
  const blocks = g.blocks.flatMap((entry: unknown) => {
    const parsed = parseGroundingBlock(entry);
    return parsed ? [parsed] : [];
  });
  return blocks.length ? { blocks } : undefined;
}

const groundedFieldSet = (grounding: UiObjectSchema["grounding"]): ReadonlySet<string> | undefined =>
  grounding ? new Set(grounding.blocks.map((b) => b.field)) : undefined;

function buildSchema(
  schemaRaw: Readonly<Record<string, unknown>>,
  binding: UiObjectBinding,
  ref: ObjectRef,
): UiObjectSchema | undefined {
  const id = extractSchemaIdentity(schemaRaw, ref.entityKind);
  if (!id) return undefined;
  const titleField = resolveTitleField(id.titleField, binding);
  const fieldRules = extractFieldRules(schemaRaw, binding.collection.fields);
  const grounding = parseGroundingSchema(schemaRaw.grounding);
  const bodyFields = extractBodyFields(schemaRaw, titleField, id.presentation?.bodyFields, groundedFieldSet(grounding));
  const acceptsBlocks = id.presentation?.acceptsBlocks ?? false;
  return {
    entityType: id.entityType,
    kind: ref.entityKind,
    titleField,
    fieldRules,
    ...(Array.isArray(schemaRaw.key)
      ? { keyFields: schemaRaw.key.filter((key): key is string => typeof key === "string") }
      : {}),
    bodyFields,
    acceptsBlocks,
    ...presentationExtras(id.presentation),
    relationSections: id.presentation?.relationSections,
    ...(grounding ? { grounding } : {}),
  };
}

function extractTitle(entity: Readonly<Record<string, unknown>>, titleField: string, fallback: string): string {
  const hit = [titleField, "title", "name"].map((k) => entity[k]).find((v) => typeof v === "string" && v.trim());
  // Imported Markdown headings may escape ASCII punctuation.
  const title = typeof hit === "string" ? hit.replace(/\\([!-/:-@[-`{-~])/g, "$1") : hit;
  return recordTitle("page.object", title, fallback);
}

function extractProperties(
  entity: Readonly<Record<string, unknown>>,
  schema: UiObjectSchema,
): Readonly<Record<string, JsonValue>> {
  const skip = new Set([schema.titleField, ...schema.bodyFields.map((b) => b.field)]);
  const props: Record<string, JsonValue> = {};
  for (const field of Object.keys(schema.fieldRules)) {
    if (skip.has(field) || !Object.hasOwn(entity, field)) continue;
    const value = entity[field];
    if (value !== undefined && isJsonValue(value)) props[field] = value;
  }
  return props;
}

async function loadBlocks(
  context: UiComponentContext,
  ref: ObjectRef,
  signal: AbortSignal,
): Promise<{ items: readonly UiBodyItem[]; statements: readonly unknown[] }> {
  const blockOps = context.operations.filter((op) => op.objectRole === "blocks");
  if (blockOps.length !== 1 || !blockOps[0]) return { items: [], statements: [] };
  const result = record(await context.invoke(blockOps[0].name, { owner: ref }, signal));
  return { items: parseRawBodyItems(result), statements: Array.isArray(result?.statements) ? result.statements : [] };
}

function bodyItemFormat(
  entity: Readonly<Record<string, unknown>>,
  entry: UiObjectSchema["bodyFields"][number],
): string {
  const format = entry.formatField ? entity[entry.formatField] : undefined;
  return typeof format === "string" && format ? format : entry.format;
}

function bodyItemLanguage(
  entity: Readonly<Record<string, unknown>>,
  entry: UiObjectSchema["bodyFields"][number],
): string | undefined {
  const raw = entry.languageField ? entity[entry.languageField] : undefined;
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

function bodyItemParticipants(
  entity: Readonly<Record<string, unknown>>,
  entry: UiObjectSchema["bodyFields"][number],
): JsonValue | undefined {
  const raw = entry.participantsField ? entity[entry.participantsField] : undefined;
  return raw !== undefined && isJsonValue(raw) ? raw : undefined;
}

function toFieldBodyItem(
  entity: Readonly<Record<string, unknown>>,
  entry: UiObjectSchema["bodyFields"][number],
): UiBodyItem | undefined {
  const val = entity[entry.field];
  if (val === undefined || val === null || !isJsonValue(val)) return undefined;
  const participants = bodyItemParticipants(entity, entry);
  const language = bodyItemLanguage(entity, entry);
  return {
    kind: "value",
    id: entry.field,
    format: bodyItemFormat(entity, entry),
    value: val,
    ...(language ? { language } : {}),
    ...(participants !== undefined ? { sequenceParticipants: participants } : {}),
  };
}

function fieldBodyItems(entity: Readonly<Record<string, unknown>>, schema: UiObjectSchema): UiBodyItem[] {
  return schema.bodyFields.flatMap((entry) => {
    const item = toFieldBodyItem(entity, entry);
    return item ? [item] : [];
  });
}

const verifyIdentity = (e: Readonly<Record<string, unknown>>, s: UiObjectSchema, b: UiObjectBinding, ref: ObjectRef) =>
  e[b.detail.idField] === ref.id && (typeof e["entityType"] !== "string" || e["entityType"] === s.entityType);

export interface LoadedObjectModel {
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly prefix: string;
  readonly rawEntity: Readonly<Record<string, unknown>>;
  readonly rawSchema: Readonly<Record<string, unknown>>;
  readonly outgoing: unknown;
  readonly incoming: unknown;
  readonly hasMissingDependencies?: boolean;
  readonly translation: ObjectTranslationState;
  readonly sourceOperation?: string;
}

function selfEmbed(
  context: UiComponentContext,
  ref: ObjectRef,
  schema: UiObjectSchema,
  entity: Readonly<Record<string, unknown>>,
): readonly UiBodyItem[] {
  if (
    !schema.selfEmbed ||
    !context.operations.some((op) => op.entityKind === ref.entityKind && op.objectRole === "rows")
  )
    return [];
  const source = schema.navigationSourceField ? entity[schema.navigationSourceField] : undefined;
  const navigationOperation =
    typeof source === "string" && context.operations.some((op) => op.name === source && op.collection)
      ? source
      : undefined;
  return [
    { kind: "embed", id: "self-embed", ref: { source: ref }, ...(navigationOperation ? { navigationOperation } : {}) },
  ];
}

function resolveDisplayTitle(
  context: UiComponentContext,
  sourceOperation: unknown,
  entity: Readonly<Record<string, unknown>>,
  titleField: string,
  fallback: string,
): string {
  const source = context.operations.find((op) => op.name === sourceOperation);
  const collection = source?.collection;
  const localized = source ? lookupLabel(source.owner, collection?.locales, "menu") : undefined;
  return localized ?? collection?.label ?? extractTitle(entity, titleField, fallback);
}

function assembleModel(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  parsed: {
    schema: UiObjectSchema;
    entity: Readonly<Record<string, unknown>>;
    rawSchema: Readonly<Record<string, unknown>>;
    dObj: Readonly<Record<string, unknown>>;
  },
  blocks: Awaited<ReturnType<typeof loadBlocks>>,
  tr: { displayEntity: Readonly<Record<string, unknown>>; translation: ObjectTranslationState },
): LoadedObjectModel {
  const { schema, entity, rawSchema, dObj } = parsed;
  const rawRev = entity["version"];
  const revision = typeof rawRev === "number" && Number.isFinite(rawRev) ? rawRev : 0;
  const source = schema.navigationSourceField ? entity[schema.navigationSourceField] : undefined;
  return {
    ...(typeof source === "string" ? { sourceOperation: source } : {}),
    binding,
    prefix: binding.detail.operation.replace(/\.get$/, ""),
    rawEntity: entity,
    rawSchema,
    outgoing: binding.detail.outgoingField ? dObj[binding.detail.outgoingField] : undefined,
    incoming: binding.detail.incomingField ? dObj[binding.detail.incomingField] : undefined,
    hasMissingDependencies: Array.isArray(dObj["missingDependencies"]) && dObj["missingDependencies"].length > 0,
    translation: tr.translation,
    model: {
      ref,
      owner: binding.owner,
      revision,
      schema,
      title: resolveDisplayTitle(context, dObj["titleSourceOperation"], tr.displayEntity, schema.titleField, ref.id),
      properties: extractProperties(tr.displayEntity, schema),
      body: [...fieldBodyItems(tr.displayEntity, schema), ...blocks.items, ...selfEmbed(context, ref, schema, entity)],
      fragmentStatements: blocks.statements,
      ...(isJsonValue(entity["evidence"]) ? { evidence: entity["evidence"] } : {}),
      relations: parseRelations(dObj, binding.detail, context.operations),
    },
  };
}

function unwrapLoaded(schemaRaw: unknown, detailRaw: unknown, binding: UiObjectBinding, ref: ObjectRef) {
  const [sObj, dObj] = [record(schemaRaw), record(detailRaw)];
  if (!sObj || !dObj) return undefined;
  const entity = binding.detail.entityField ? record(dObj[binding.detail.entityField]) : dObj;
  const schema = buildSchema(sObj, binding, ref);
  if (!entity || !schema || !verifyIdentity(entity, schema, binding, ref)) return undefined;
  return { dObj, entity, rawSchema: sObj, schema };
}

export async function loadObjectModel(
  context: UiComponentContext,
  ref: ObjectRef,
  signal: AbortSignal,
  readingLang?: string,
): Promise<LoadedObjectModel> {
  const binding = resolveObjectBinding(context.operations, ref.entityKind);
  if (!binding) throw new Error("unavailable");
  const [schemaRaw, detailRaw] = await Promise.all([
    context.invoke(binding.schemaOperation, {}, signal),
    context.invoke(binding.detail.operation, { [binding.detail.inputField]: ref.id }, signal),
  ]);
  const parsed = unwrapLoaded(schemaRaw, detailRaw, binding, ref);
  if (!parsed) throw new Error("unavailable");
  const prefix = binding.detail.operation.replace(/\.get$/, "");
  const [blocks, tr] = await Promise.all([
    parsed.schema.acceptsBlocks ? loadBlocks(context, ref, signal) : Promise.resolve({ items: [], statements: [] }),
    loadObjectTranslation(context, prefix, ref.id, parsed.entity, parsed.rawSchema, readingLang, signal),
  ]);
  return assembleModel(context, binding, ref, parsed, blocks, tr);
}
