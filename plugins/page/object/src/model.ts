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

function resolveTitleField(idTitle: string | undefined, binding: UiObjectBinding): string {
  return idTitle ?? binding.detail.titleField ?? binding.collection.titleField ?? "title";
}

function presentationExtras(pres?: { readonly selfEmbed?: true; readonly layout?: UiObjectSchema["layout"] }) {
  return {
    ...(pres?.selfEmbed === true ? { selfEmbed: true as const } : {}),
    ...(pres?.layout !== undefined ? { layout: pres.layout } : {}),
  };
}

function buildSchema(
  schemaRaw: Readonly<Record<string, unknown>>,
  binding: UiObjectBinding,
  ref: ObjectRef,
): UiObjectSchema | undefined {
  const id = extractSchemaIdentity(schemaRaw, ref.entityKind);
  if (!id) return undefined;
  const titleField = resolveTitleField(id.titleField, binding);
  return {
    entityType: id.entityType,
    kind: ref.entityKind,
    titleField,
    fieldRules: extractFieldRules(schemaRaw, binding.collection.fields),
    bodyFields: extractBodyFields(schemaRaw, titleField, id.presentation?.bodyFields),
    acceptsBlocks: id.presentation?.acceptsBlocks ?? false,
    ...presentationExtras(id.presentation),
  };
}

function extractTitle(entity: Readonly<Record<string, unknown>>, titleField: string, fallback: string): string {
  for (const key of [titleField, "title", "name"]) {
    const val = entity[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return fallback;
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
  const res = await context.invoke(blockOps[0].name, { owner: ref }, signal);
  return parseRawBodyItems(res);
}

function fieldBodyItems(entity: Readonly<Record<string, unknown>>, schema: UiObjectSchema): UiBodyItem[] {
  const out: UiBodyItem[] = [];
  for (const entry of schema.bodyFields) {
    const val = entity[entry.field];
    if (val !== undefined && val !== null && isJsonValue(val)) {
      out.push({ kind: "value", id: entry.field, format: entry.format, value: val });
    }
  }
  return out;
}

function verifyIdentity(
  entity: Readonly<Record<string, unknown>>,
  schema: UiObjectSchema,
  binding: UiObjectBinding,
  ref: ObjectRef,
): boolean {
  if (entity[binding.detail.idField] !== ref.id) return false;
  const rawType = entity["entityType"];
  return typeof rawType !== "string" || rawType === schema.entityType;
}

export interface LoadedObjectModel {
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly prefix: string;
  readonly rawEntity: Readonly<Record<string, unknown>>;
  readonly rawSchema: Readonly<Record<string, unknown>>;
  readonly outgoing: unknown;
  readonly incoming: unknown;
}

function assembleModel(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  schema: UiObjectSchema,
  entity: Readonly<Record<string, unknown>>,
  rawSchema: Readonly<Record<string, unknown>>,
  dObj: Readonly<Record<string, unknown>>,
  blockItems: readonly UiBodyItem[],
): LoadedObjectModel {
  const hasRows = context.operations.some((op) => op.entityKind === ref.entityKind && op.objectRole === "rows");
  const selfItem: readonly UiBodyItem[] =
    schema.selfEmbed === true && hasRows ? [{ kind: "embed", id: "self-embed", ref: { source: ref } }] : [];
  const rawRev = entity["version"];
  const revision = typeof rawRev === "number" && Number.isFinite(rawRev) ? rawRev : 0;
  return {
    binding,
    prefix: binding.detail.operation.replace(/\.get$/, ""),
    rawEntity: entity,
    rawSchema,
    outgoing: binding.detail.outgoingField ? dObj[binding.detail.outgoingField] : undefined,
    incoming: binding.detail.incomingField ? dObj[binding.detail.incomingField] : undefined,
    model: {
      ref,
      owner: binding.owner,
      revision,
      schema,
      title: extractTitle(entity, schema.titleField, ref.id),
      properties: extractProperties(entity, schema),
      body: [...fieldBodyItems(entity, schema), ...blockItems, ...selfItem],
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
): Promise<LoadedObjectModel> {
  const binding = resolveObjectBinding(context.operations, ref.entityKind);
  if (!binding) throw new Error("unavailable");
  const [schemaRaw, detailRaw] = await Promise.all([
    context.invoke(binding.schemaOperation, {}, signal),
    context.invoke(binding.detail.operation, { [binding.detail.inputField]: ref.id }, signal),
  ]);
  const parsed = unwrapLoaded(schemaRaw, detailRaw, binding, ref);
  if (!parsed) throw new Error("unavailable");
  const blockItems = parsed.schema.acceptsBlocks ? await loadBlocks(context, ref, signal) : [];
  return assembleModel(context, binding, ref, parsed.schema, parsed.entity, parsed.rawSchema, parsed.dObj, blockItems);
}
