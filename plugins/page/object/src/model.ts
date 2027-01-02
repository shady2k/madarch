import { lookupLabel, recordTitle } from "@madarch/contract-i18n";
import {
  extractBodyFields,
  extractFieldRules,
  extractSchemaIdentity,
  isJsonValue,
  parseRawBodyItems,
} from "@madarch/contract-object";
import {
  jsonObject,
  record,
  type JsonObject,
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

const isJsonArray = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);

const isGroundableKind = (kind: JsonValue | undefined): kind is "field" | "step-list" | "text-list" =>
  kind === "field" || kind === "step-list" || kind === "text-list";

function parseGroundingBlock(entry: JsonValue) {
  const row = jsonObject(entry);
  if (!row || typeof row.field !== "string" || !isGroundableKind(row.kind)) return undefined;
  return { field: row.field, kind: row.kind, ...(row.required === true ? { required: true as const } : {}) };
}

function parseGroundingSchema(raw: JsonValue | undefined): UiObjectSchema["grounding"] {
  const g = jsonObject(raw);
  if (!isJsonArray(g?.blocks)) return undefined;
  const blocks = g.blocks.flatMap((entry) => {
    const parsed = parseGroundingBlock(entry);
    return parsed ? [parsed] : [];
  });
  return blocks.length ? { blocks } : undefined;
}

const groundedFieldSet = (grounding: UiObjectSchema["grounding"]): ReadonlySet<string> | undefined =>
  grounding ? new Set(grounding.blocks.map((b) => b.field)) : undefined;

function buildSchema(schemaRaw: JsonObject, binding: UiObjectBinding, ref: ObjectRef): UiObjectSchema | undefined {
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

const MAX_FALLBACK_TITLE = 80;
const normalizeText = (value: string): string => value.replace(/\s+/g, " ").trim();
function shortenTitle(text: string, max = MAX_FALLBACK_TITLE): string {
  const clean = normalizeText(text);
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
function bodyMirrorsTitle(
  entity: JsonObject,
  bodyFields: readonly { readonly field: string }[],
  title: string,
): boolean {
  const normalized = normalizeText(title);
  return bodyFields.some((entry) => {
    const val = entity[entry.field];
    return typeof val === "string" && normalizeText(val) === normalized;
  });
}
function extractTitle(
  entity: JsonObject,
  titleField: string,
  bodyFields: readonly { readonly field: string }[],
  fallback: string,
): string {
  const direct = [titleField, "title", "name"].map((k) => entity[k]).find((v) => typeof v === "string" && v.trim());
  const raw =
    typeof direct === "string"
      ? direct
      : bodyFields.map((b) => entity[b.field]).find((v) => typeof v === "string" && v.trim());
  // Imported Markdown headings may escape ASCII punctuation.
  const unescaped = typeof raw === "string" ? raw.replace(/\\([!-/:-@[-`{-~])/g, "$1") : undefined;
  const title =
    unescaped !== undefined && (typeof direct !== "string" || bodyMirrorsTitle(entity, bodyFields, unescaped))
      ? shortenTitle(unescaped)
      : unescaped;
  return recordTitle("page.object", title, fallback);
}

function extractProperties(entity: JsonObject, schema: UiObjectSchema): Readonly<Record<string, JsonValue>> {
  const skip = new Set([schema.titleField, ...schema.bodyFields.map((b) => b.field)]);
  const props: Record<string, JsonValue> = {};
  for (const field of Object.keys(schema.fieldRules)) {
    if (skip.has(field) || schema.fieldRules[field]?.internal || !Object.hasOwn(entity, field)) continue;
    const value = entity[field];
    if (value !== undefined && isJsonValue(value)) props[field] = value;
  }
  return props;
}

const asNonEmpty = (value: JsonValue | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function parseStatements(value: readonly object[]): JsonObject[] {
  return value.flatMap((entry) => {
    const row = isJsonValue(entry) ? jsonObject(entry) : undefined;
    return row ? [row] : [];
  });
}

async function loadBlocks(
  context: UiComponentContext,
  ref: ObjectRef,
  signal: AbortSignal,
): Promise<{ items: readonly UiBodyItem[]; statements: readonly JsonObject[] }> {
  const blockOps = context.operations.filter((op) => op.objectRole === "blocks");
  if (blockOps.length !== 1 || !blockOps[0]) return { items: [], statements: [] };
  const result = record(await context.invoke(blockOps[0].name, { owner: ref }, signal));
  return {
    items: parseRawBodyItems(result),
    statements: parseStatements(Array.isArray(result?.statements) ? result.statements : []),
  };
}

function bodyItemFormat(entity: JsonObject, entry: UiObjectSchema["bodyFields"][number]): string {
  const format = entry.formatField ? entity[entry.formatField] : undefined;
  return typeof format === "string" && format ? format : entry.format;
}

function bodyItemLanguage(entity: JsonObject, entry: UiObjectSchema["bodyFields"][number]): string | undefined {
  const raw = entry.languageField ? entity[entry.languageField] : undefined;
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

function bodyItemParticipants(entity: JsonObject, entry: UiObjectSchema["bodyFields"][number]): JsonValue | undefined {
  const raw = entry.participantsField ? entity[entry.participantsField] : undefined;
  return raw !== undefined && isJsonValue(raw) ? raw : undefined;
}

function toFieldBodyItem(entity: JsonObject, entry: UiObjectSchema["bodyFields"][number]): UiBodyItem | undefined {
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

function fieldBodyItems(entity: JsonObject, schema: UiObjectSchema, displayTitle: string): UiBodyItem[] {
  const normalizedTitle = normalizeText(displayTitle);
  return schema.bodyFields.flatMap((entry) => {
    const val = entity[entry.field];
    if (typeof val === "string" && normalizedTitle && normalizeText(val) === normalizedTitle) return [];
    const item = toFieldBodyItem(entity, entry);
    return item ? [item] : [];
  });
}

const verifyIdentity = (e: JsonObject, s: UiObjectSchema, b: UiObjectBinding, ref: ObjectRef) =>
  e[b.detail.idField] === ref.id && (typeof e["entityType"] !== "string" || e["entityType"] === s.entityType);

export interface LoadedObjectModel {
  readonly model: UiObjectModel;
  readonly binding: UiObjectBinding;
  readonly prefix: string;
  readonly rawEntity: JsonObject;
  readonly rawSchema: JsonObject;
  readonly outgoing: JsonValue | undefined;
  readonly incoming: JsonValue | undefined;
  readonly hasMissingDependencies?: boolean;
  readonly translation: ObjectTranslationState;
  readonly sourceOperation?: string;
}

function selfEmbed(
  context: UiComponentContext,
  ref: ObjectRef,
  schema: UiObjectSchema,
  entity: JsonObject,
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

function defaultQuerySourceOperation(
  schema: UiObjectSchema,
  rawSchema: JsonObject,
  entity: JsonObject,
): string | undefined {
  const field = schema.selfEmbed && rawSchema["systemConfig"] === true ? schema.navigationSourceField : undefined;
  return entity["isDefault"] === true && field ? asNonEmpty(entity[field]) : undefined;
}

function resolveDisplayTitle(
  context: UiComponentContext,
  sourceOperation: string | undefined,
  entity: JsonObject,
  schema: UiObjectSchema,
  fallback: string,
): string {
  const source = context.operations.find((op) => op.name === sourceOperation);
  const collection = source?.collection;
  const localized = source ? lookupLabel(`entity.${source.owner}`, collection?.locales, "menu") : undefined;
  return localized ?? collection?.label ?? extractTitle(entity, schema.titleField, schema.bodyFields, fallback);
}

const modelRevision = (value: JsonValue | undefined) =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;
const hasMissingDependencies = (value: JsonValue | undefined) => Array.isArray(value) && value.length > 0;

function buildObjectModel(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  schema: UiObjectSchema,
  entity: JsonObject,
  dObj: JsonObject,
  blocks: Awaited<ReturnType<typeof loadBlocks>>,
  displayEntity: JsonObject,
  {
    recordSources,
    titleSourceOperation,
  }: { recordSources: JsonObject | undefined; titleSourceOperation?: string | undefined },
): UiObjectModel {
  const sourceTitle = asNonEmpty(jsonObject(recordSources?.statement)?.title);
  const title = sourceTitle ?? resolveDisplayTitle(context, titleSourceOperation, displayEntity, schema, ref.id);
  return {
    ref,
    owner: binding.owner,
    revision: modelRevision(entity.version),
    schema,
    title,
    properties: extractProperties(displayEntity, schema),
    body: [
      ...fieldBodyItems(displayEntity, schema, recordSources ? "" : title),
      ...blocks.items,
      ...selfEmbed(context, ref, schema, entity),
    ],
    fragmentStatements: blocks.statements,
    ...(recordSources ? { recordSources } : {}),
    ...(isJsonValue(entity["evidence"]) ? { evidence: entity["evidence"] } : {}),
    relations: parseRelations(dObj, binding.detail, context.operations),
  };
}

function assembleModel(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  parsed: {
    schema: UiObjectSchema;
    entity: JsonObject;
    rawSchema: JsonObject;
    dObj: JsonObject;
  },
  blocks: Awaited<ReturnType<typeof loadBlocks>>,
  tr: { displayEntity: JsonObject; translation: ObjectTranslationState },
  recordSources: JsonObject | undefined,
  titleSourceOperation?: string,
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
    model: buildObjectModel(context, binding, ref, schema, entity, dObj, blocks, tr.displayEntity, {
      recordSources,
      titleSourceOperation,
    }),
  };
}

function checkedObject(value: object | undefined): JsonObject | undefined {
  if (!value) return undefined;
  // In-process operation replies can include optional fields set to undefined.
  const defined = Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
  return isJsonValue(defined) ? jsonObject(defined) : undefined;
}

function unwrapLoaded(
  sObj: JsonObject | undefined,
  detailRaw: object | undefined,
  binding: UiObjectBinding,
  ref: ObjectRef,
) {
  const dObj = checkedObject(detailRaw);
  if (!sObj || !dObj) return undefined;
  const entity = binding.detail.entityField ? jsonObject(dObj[binding.detail.entityField]) : dObj;
  const schema = buildSchema(sObj, binding, ref);
  if (!entity || !schema || !verifyIdentity(entity, schema, binding, ref)) return undefined;
  return { dObj, entity, rawSchema: sObj, schema };
}

function withNeighborMetadata(edge: JsonObject): JsonObject {
  const neighbor = jsonObject(edge.neighbor);
  const rest = { ...edge };
  delete rest["targetType"];
  delete rest["label"];
  return {
    ...rest,
    ...(neighbor?.type !== undefined && { targetType: neighbor.type }),
    ...(neighbor?.title !== undefined && { label: neighbor.title }),
  };
}

function cardEdges(value: JsonObject | undefined) {
  if (value?.status !== "found" || !Array.isArray(value.items)) throw new Error("unavailable");
  const edges: JsonObject[] = [];
  for (const item of value.items) {
    const edge = checkedObject(record(item));
    if (!edge) continue;
    edges.push(withNeighborMetadata(edge));
  }
  return edges;
}

async function loadGraphEdges(context: UiComponentContext, id: string, signal: AbortSignal) {
  const edges: JsonObject[] = [];
  let cursor: string | undefined;
  do {
    const page = record(await context.invoke("graph.neighbors", { id, ...(cursor && { cursor }) }, signal));
    edges.push(...cardEdges(checkedObject(page)));
    cursor = typeof page?.cursor === "string" ? page.cursor : undefined;
  } while (cursor);
  return edges;
}

function requiredGraphDependency(item: JsonValue) {
  const value = jsonObject(item);
  if (
    !value ||
    value.requiredForFillOnly === true ||
    typeof value.relationType !== "string" ||
    !isJsonArray(value.targets)
  )
    return;
  return { relation: value.relationType, targets: value.targets };
}

function missingGraphDependencies(schema: JsonObject | undefined, edges: readonly JsonObject[], id: string) {
  const dependencies = jsonObject(schema?.dag)?.dependencies;
  if (!isJsonArray(dependencies)) return [];
  const required = jsonObject(jsonObject(schema?.relations)?.required);
  const keyEdge = jsonObject(schema?.keyEdge);
  return dependencies.flatMap((item) => {
    const dependency = requiredGraphDependency(item);
    if (!dependency) return [];
    const { relation, targets } = dependency;
    const inverse = keyEdge?.relationType === relation && keyEdge.side === "to";
    const count = jsonObject(required?.[relation])?.count;
    const matches = edges.filter(
      (edge) =>
        edge.relationType === relation &&
        edge[inverse ? "toId" : "fromId"] === id &&
        targets.some((target) => target === edge.targetType),
    );
    return matches.length < (typeof count === "number" ? count : 1) ? [relation] : [];
  });
}

function graphEntity(shown: JsonObject | undefined, id: string) {
  const fields = jsonObject(shown?.fields);
  if (shown?.status !== "found" || shown.id !== id || !fields || shown.fieldsTruncated === true)
    throw new Error("unavailable");
  return { ...fields, ...(shown.evidence ? { evidence: shown.evidence } : {}) };
}

async function graphDetail(
  context: UiComponentContext,
  binding: UiObjectBinding,
  ref: ObjectRef,
  signal: AbortSignal,
  schema: Promise<JsonObject | undefined>,
) {
  const shown = record(await context.invoke("graph.show", { id: ref.id, include: ["fields", "evidence"] }, signal));
  const entity = graphEntity(checkedObject(shown), ref.id);
  const [edges, rawSchema] = await Promise.all([loadGraphEdges(context, ref.id, signal), schema]);
  const { entityField, outgoingField, incomingField } = binding.detail;
  return {
    ...(entityField ? { [entityField]: entity } : entity),
    missingDependencies: missingGraphDependencies(rawSchema, edges, ref.id),
    ...(outgoingField ? { [outgoingField]: edges.filter((edge) => edge.fromId === ref.id) } : {}),
    ...(incomingField ? { [incomingField]: edges.filter((edge) => edge.toId === ref.id) } : {}),
  };
}

const operationName = (value: JsonValue | undefined): string | undefined =>
  typeof value === "string" ? value : undefined;

async function loadRecordSources(context: UiComponentContext, ref: ObjectRef, signal: AbortSignal) {
  const operation = context.operations.find((op) => op.objectRole === "sources" && op.entityKind === ref.entityKind);
  if (!operation) return undefined;
  const detail = checkedObject(record(await context.invoke(operation.name, { id: ref.id }, signal)));
  const statement = jsonObject(detail?.entity);
  return statement?.id === ref.id && isJsonArray(detail?.grounds) ? { statement, grounds: detail.grounds } : undefined;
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
  const checkedSchema = schemaRequest.then((raw) => checkedObject(record(raw)));
  const [schemaRaw, detailRaw] = await Promise.all([
    checkedSchema,
    binding.entityType
      ? graphDetail(context, binding, ref, signal, checkedSchema)
      : context.invoke(binding.detail.operation, { [binding.detail.inputField]: ref.id }, signal),
  ]);
  const parsed = unwrapLoaded(schemaRaw, record(detailRaw), binding, ref);
  if (!parsed) throw new Error("unavailable");
  const prefix = binding.detail.operation.replace(/\.get$/, "");
  const [blocks, tr, recordSources] = await Promise.all([
    parsed.schema.acceptsBlocks ? loadBlocks(context, ref, signal) : Promise.resolve({ items: [], statements: [] }),
    loadObjectTranslation(context, prefix, ref.id, parsed.entity, parsed.rawSchema, readingLang, signal),
    loadRecordSources(context, ref, signal),
  ]);
  const titleSource =
    parsed.dObj["titleSourceOperation"] ?? defaultQuerySourceOperation(parsed.schema, parsed.rawSchema, parsed.entity);
  return assembleModel(context, binding, ref, parsed, blocks, tr, recordSources, operationName(titleSource));
}
