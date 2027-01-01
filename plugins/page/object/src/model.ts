import { recordTitle } from "@madarch/contract-i18n";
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

function buildSchema(
  schemaRaw: Readonly<Record<string, unknown>>,
  binding: UiObjectBinding,
  ref: ObjectRef,
): UiObjectSchema | undefined {
  const id = extractSchemaIdentity(schemaRaw, ref.entityKind);
  if (!id) return undefined;
  const titleField = resolveTitleField(id.titleField, binding);
  const fieldRules = extractFieldRules(schemaRaw, binding.collection.fields);
  const bodyFields = extractBodyFields(schemaRaw, titleField, id.presentation?.bodyFields);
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
  };
}

const MAX_FALLBACK_TITLE = 80;
const normalizeText = (value: string): string => value.replace(/\s+/g, " ").trim();
function shortenTitle(text: string, max = MAX_FALLBACK_TITLE): string {
  const clean = normalizeText(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
function extractTitle(
  entity: Readonly<Record<string, unknown>>,
  titleField: string,
  bodyFields: readonly { readonly field: string }[],
  fallback: string,
): string {
  const direct = [titleField, "title", "name"].map((k) => entity[k]).find((v) => typeof v === "string" && v.trim());
  if (typeof direct === "string") return recordTitle("page.object", direct, fallback);
  const bodyHit = bodyFields.map((b) => entity[b.field]).find((v) => typeof v === "string" && v.trim());
  return recordTitle("page.object", typeof bodyHit === "string" ? shortenTitle(bodyHit) : undefined, fallback);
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
): Promise<readonly UiBodyItem[]> {
  const blockOps = context.operations.filter((op) => op.objectRole === "blocks");
  if (blockOps.length !== 1 || !blockOps[0]) return [];
  return parseRawBodyItems(await context.invoke(blockOps[0].name, { owner: ref }, signal));
}

function fieldBodyItems(
  entity: Readonly<Record<string, unknown>>,
  schema: UiObjectSchema,
  displayTitle: string,
): UiBodyItem[] {
  const out: UiBodyItem[] = [];
  const normalizedTitle = normalizeText(displayTitle);
  for (const entry of schema.bodyFields) {
    const val = entity[entry.field];
    if (val === undefined || val === null || !isJsonValue(val)) continue;
    if (typeof val === "string" && normalizedTitle && normalizeText(val) === normalizedTitle) continue;
    out.push({ kind: "value", id: entry.field, format: entry.format, value: val });
  }
  return out;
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
  schema: UiObjectSchema,
  fallback: string,
): string {
  const source = context.operations.find((op) => op.name === sourceOperation);
  return source?.collection?.label ?? extractTitle(entity, schema.titleField, schema.bodyFields, fallback);
}

function buildObjectModel(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  schema: UiObjectSchema,
  entity: Readonly<Record<string, unknown>>,
  dObj: Readonly<Record<string, unknown>>,
  blockItems: readonly UiBodyItem[],
  displayEntity: Readonly<Record<string, unknown>>,
): UiObjectModel {
  const rawRev = entity["version"];
  const revision = typeof rawRev === "number" && Number.isFinite(rawRev) ? rawRev : 0;
  const title = resolveDisplayTitle(context, dObj["titleSourceOperation"], displayEntity, schema, ref.id);
  const body = [
    ...fieldBodyItems(displayEntity, schema, title),
    ...blockItems,
    ...selfEmbed(context, ref, schema, entity),
  ];
  return {
    ref,
    owner: binding.owner,
    revision,
    schema,
    title,
    properties: extractProperties(displayEntity, schema),
    body,
    relations: parseRelations(dObj, binding.detail, context.operations),
  };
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
  blockItems: readonly UiBodyItem[],
  tr: { displayEntity: Readonly<Record<string, unknown>>; translation: ObjectTranslationState },
): LoadedObjectModel {
  const { schema, entity, rawSchema, dObj } = parsed;
  const source = schema.navigationSourceField ? entity[schema.navigationSourceField] : undefined;
  return {
    ...(typeof source === "string" ? { sourceOperation: source } : {}),
    binding,
    prefix: binding.detail.operation.replace(/\.get$/, ""),
    rawEntity: entity,
    rawSchema,
    outgoing: binding.detail.outgoingField ? dObj[binding.detail.outgoingField] : undefined,
    incoming: binding.detail.incomingField ? dObj[binding.detail.incomingField] : undefined,
    translation: tr.translation,
    model: buildObjectModel(context, binding, ref, schema, entity, dObj, blockItems, tr.displayEntity),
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
  const [blockItems, tr] = await Promise.all([
    parsed.schema.acceptsBlocks ? loadBlocks(context, ref, signal) : Promise.resolve([]),
    loadObjectTranslation(context, prefix, ref.id, parsed.entity, parsed.rawSchema, readingLang, signal),
  ]);
  return assembleModel(context, binding, ref, parsed, blockItems, tr);
}
