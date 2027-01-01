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

type ModelValue = object | string | number | boolean | bigint | symbol | null | undefined;

const resolveTitleField = (idTitle: string | undefined, binding: UiObjectBinding): string =>
  idTitle ?? binding.detail.titleField ?? binding.collection.titleField ?? "title";
const presentationExtras = (pres?: Pick<UiObjectSchema, "selfEmbed" | "layout" | "navigationSourceField">) => ({
  ...(pres?.navigationSourceField ? { navigationSourceField: pres.navigationSourceField } : {}),
  ...(pres?.selfEmbed === true ? { selfEmbed: true as const } : {}),
  ...(pres?.layout !== undefined ? { layout: pres.layout } : {}),
});

const isGroundableKind = (kind: ModelValue): kind is "field" | "step-list" | "text-list" =>
  kind === "field" || kind === "step-list" || kind === "text-list";

function parseGroundingBlock(entry: ModelValue) {
  const row = record(entry);
  if (!row || typeof row.field !== "string" || !isGroundableKind(row.kind as ModelValue)) return undefined;
  return {
    field: row.field,
    kind: row.kind as "field" | "step-list" | "text-list",
    ...(row.required === true ? { required: true as const } : {}),
  };
}

function parseGroundingSchema(raw: ModelValue): UiObjectSchema["grounding"] {
  const g = record(raw);
  if (!Array.isArray(g?.blocks)) return undefined;
  const blocks = g.blocks.flatMap((entry: ModelValue) => {
    const parsed = parseGroundingBlock(entry);
    return parsed ? [parsed] : [];
  });
  return blocks.length ? { blocks } : undefined;
}

const groundedFieldSet = (grounding: UiObjectSchema["grounding"]): ReadonlySet<string> | undefined =>
  grounding ? new Set(grounding.blocks.map((b) => b.field)) : undefined;

function buildSchema(
  schemaRaw: Readonly<Record<string, ModelValue>>,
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

function extractTitle(entity: Readonly<Record<string, ModelValue>>, titleField: string, fallback: string): string {
  const hit = [titleField, "title", "name"].map((k) => entity[k]).find((v) => typeof v === "string" && v.trim());
  // Imported Markdown headings may escape ASCII punctuation.
  const title = typeof hit === "string" ? hit.replace(/\\([!-/:-@[-`{-~])/g, "$1") : hit;
  return recordTitle("page.object", title, fallback);
}

function extractProperties(
  entity: Readonly<Record<string, ModelValue>>,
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
): Promise<{ items: readonly UiBodyItem[]; statements: readonly ModelValue[] }> {
  const blockOps = context.operations.filter((op) => op.objectRole === "blocks");
  if (blockOps.length !== 1 || !blockOps[0]) return { items: [], statements: [] };
  const result = record(await context.invoke(blockOps[0].name, { owner: ref }, signal));
  return { items: parseRawBodyItems(result), statements: Array.isArray(result?.statements) ? result.statements : [] };
}

function bodyItemFormat(
  entity: Readonly<Record<string, ModelValue>>,
  entry: UiObjectSchema["bodyFields"][number],
): string {
  const format = entry.formatField ? entity[entry.formatField] : undefined;
  return typeof format === "string" && format ? format : entry.format;
}

function bodyItemLanguage(
  entity: Readonly<Record<string, ModelValue>>,
  entry: UiObjectSchema["bodyFields"][number],
): string | undefined {
  const raw = entry.languageField ? entity[entry.languageField] : undefined;
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

function bodyItemParticipants(
  entity: Readonly<Record<string, ModelValue>>,
  entry: UiObjectSchema["bodyFields"][number],
): JsonValue | undefined {
  const raw = entry.participantsField ? entity[entry.participantsField] : undefined;
  return raw !== undefined && isJsonValue(raw) ? raw : undefined;
}

function toFieldBodyItem(
  entity: Readonly<Record<string, ModelValue>>,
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

function fieldBodyItems(entity: Readonly<Record<string, ModelValue>>, schema: UiObjectSchema): UiBodyItem[] {
  return schema.bodyFields.flatMap((entry) => {
    const item = toFieldBodyItem(entity, entry);
    return item ? [item] : [];
  });
}

const verifyIdentity = (
  e: Readonly<Record<string, ModelValue>>,
  s: UiObjectSchema,
  b: UiObjectBinding,
  ref: ObjectRef,
) => e[b.detail.idField] === ref.id && (typeof e["entityType"] !== "string" || e["entityType"] === s.entityType);

export interface LoadedObjectModel {
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly prefix: string;
  readonly rawEntity: Readonly<Record<string, ModelValue>>;
  readonly rawSchema: Readonly<Record<string, ModelValue>>;
  readonly outgoing: ModelValue;
  readonly incoming: ModelValue;
  readonly hasMissingDependencies?: boolean;
  readonly translation: ObjectTranslationState;
  readonly sourceOperation?: string;
}

function selfEmbed(
  context: UiComponentContext,
  ref: ObjectRef,
  schema: UiObjectSchema,
  entity: Readonly<Record<string, ModelValue>>,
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
  sourceOperation: ModelValue,
  entity: Readonly<Record<string, ModelValue>>,
  titleField: string,
  fallback: string,
): string {
  const source = context.operations.find((op) => op.name === sourceOperation);
  const collection = source?.collection;
  const localized = source ? lookupLabel(source.owner, collection?.locales, "menu") : undefined;
  return localized ?? collection?.label ?? extractTitle(entity, titleField, fallback);
}

const modelRevision = (value: ModelValue) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const hasMissingDependencies = (value: ModelValue) => Array.isArray(value) && value.length > 0;

function assembleModel(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  parsed: {
    schema: UiObjectSchema;
    entity: Readonly<Record<string, ModelValue>>;
    rawSchema: Readonly<Record<string, ModelValue>>;
    dObj: Readonly<Record<string, ModelValue>>;
  },
  blocks: Awaited<ReturnType<typeof loadBlocks>>,
  tr: { displayEntity: Readonly<Record<string, ModelValue>>; translation: ObjectTranslationState },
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
    hasMissingDependencies: hasMissingDependencies(dObj["missingDependencies"]),
    translation: tr.translation,
    model: {
      ref,
      owner: binding.owner,
      revision: modelRevision(entity.version),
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

function unwrapLoaded(schemaRaw: ModelValue, detailRaw: ModelValue, binding: UiObjectBinding, ref: ObjectRef) {
  const [sObj, dObj] = [record(schemaRaw), record(detailRaw)];
  if (!sObj || !dObj) return undefined;
  const entity = binding.detail.entityField ? record(dObj[binding.detail.entityField]) : dObj;
  const schema = buildSchema(sObj as Readonly<Record<string, ModelValue>>, binding, ref);
  if (!entity || !schema || !verifyIdentity(entity as Readonly<Record<string, ModelValue>>, schema, binding, ref))
    return undefined;
  return {
    dObj: dObj as Record<string, ModelValue>,
    entity: entity as Record<string, ModelValue>,
    rawSchema: sObj as Record<string, ModelValue>,
    schema,
  };
}

function cardEdges(page: ModelValue) {
  const value = record(page);
  if (value?.status !== "found" || !Array.isArray(value.items)) throw new Error("unavailable");
  return (value.items as ModelValue[]).flatMap((item) => {
    const edge = record(item);
    if (!edge) return [];
    const neighbor = record(edge.neighbor);
    return [
      {
        ...(edge as Record<string, ModelValue>),
        targetType: neighbor?.type as ModelValue,
        label: neighbor?.title as ModelValue,
      },
    ];
  });
}

async function loadGraphEdges(context: UiComponentContext, id: string, signal: AbortSignal) {
  const edges: Readonly<Record<string, ModelValue>>[] = [];
  let cursor: string | undefined;
  do {
    const page = record(await context.invoke("graph.neighbors", { id, ...(cursor && { cursor }) }, signal));
    edges.push(...cardEdges(page));
    cursor = typeof page?.cursor === "string" ? page.cursor : undefined;
  } while (cursor);
  return edges;
}

function requiredGraphDependency(item: ModelValue) {
  const value = record(item);
  if (
    !value ||
    value.requiredForFillOnly === true ||
    typeof value.relationType !== "string" ||
    !Array.isArray(value.targets)
  )
    return;
  return { relation: value.relationType, targets: value.targets as ModelValue[] };
}

function missingGraphDependencies(
  schema: ModelValue,
  edges: readonly Readonly<Record<string, ModelValue>>[],
  id: string,
) {
  const raw = record(schema);
  const dependencies = record(raw?.dag)?.dependencies;
  if (!Array.isArray(dependencies)) return [];
  const required = record(record(raw?.relations)?.required);
  const keyEdge = record(raw?.keyEdge);
  return (dependencies as ModelValue[]).flatMap((item) => {
    const dependency = requiredGraphDependency(item);
    if (!dependency) return [];
    const { relation, targets } = dependency;
    const inverse = keyEdge?.relationType === relation && keyEdge.side === "to";
    const count = record(required?.[relation])?.count;
    const matches = edges.filter(
      (edge) =>
        edge.relationType === relation && edge[inverse ? "toId" : "fromId"] === id && targets.includes(edge.targetType),
    );
    return matches.length < (typeof count === "number" ? count : 1) ? [relation] : [];
  });
}

function graphEntity(shown: Readonly<Record<string, ModelValue>> | undefined, id: string) {
  const fields = record(shown?.fields);
  if (shown?.status !== "found" || shown.id !== id || !fields || shown.fieldsTruncated === true)
    throw new Error("unavailable");
  return { ...fields, ...(shown.evidence ? { evidence: shown.evidence } : {}) };
}

async function graphDetail(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  signal: AbortSignal,
  schema: Promise<ModelValue>,
) {
  const shown = record(await context.invoke("graph.show", { id: ref.id, include: ["fields", "evidence"] }, signal));
  const entity = graphEntity(shown as Readonly<Record<string, ModelValue>> | undefined, ref.id);
  const [edges, rawSchema] = await Promise.all([loadGraphEdges(context, ref.id, signal), schema]);
  const { entityField, outgoingField, incomingField } = binding.detail;
  return {
    ...(entityField ? { [entityField]: entity } : entity),
    missingDependencies: missingGraphDependencies(rawSchema, edges, ref.id),
    ...(outgoingField ? { [outgoingField]: edges.filter((edge) => edge.fromId === ref.id) } : {}),
    ...(incomingField ? { [incomingField]: edges.filter((edge) => edge.toId === ref.id) } : {}),
  };
}

export async function loadObjectModel(
  context: UiComponentContext,
  ref: ObjectRef,
  signal: AbortSignal,
  readingLang?: string,
): Promise<LoadedObjectModel> {
  const binding = resolveObjectBinding(context.operations, ref.entityKind);
  if (!binding) throw new Error("unavailable");
  const schemaRequest = binding.entityType
    ? context.invoke("graph.types", { type: binding.entityType }, signal).then((value) => record(value)?.schema)
    : binding.schemaOperation
      ? context.invoke(binding.schemaOperation, {}, signal)
      : Promise.resolve(undefined);
  const [schemaRaw, detailRaw] = await Promise.all([
    schemaRequest,
    binding.entityType
      ? graphDetail(context, binding, ref, signal, schemaRequest as Promise<ModelValue>)
      : context.invoke(binding.detail.operation, { [binding.detail.inputField]: ref.id }, signal),
  ]);
  const parsed = unwrapLoaded(schemaRaw as ModelValue, detailRaw as ModelValue, binding, ref);
  if (!parsed) throw new Error("unavailable");
  const prefix = binding.detail.operation.replace(/\.get$/, "");
  const [blocks, tr] = await Promise.all([
    parsed.schema.acceptsBlocks ? loadBlocks(context, ref, signal) : Promise.resolve({ items: [], statements: [] }),
    loadObjectTranslation(context, prefix, ref.id, parsed.entity, parsed.rawSchema, readingLang, signal),
  ]);
  return assembleModel(context, binding, ref, parsed, blocks, tr as Parameters<typeof assembleModel>[5]);
}
