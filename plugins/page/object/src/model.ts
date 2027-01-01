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

const asNonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

async function readFoundFields(context: UiComponentContext, id: string, signal: AbortSignal) {
  const shown = record(await context.invoke("graph.show", { id, include: ["fields"] }, signal));
  return shown?.status === "found" ? record(shown.fields) : undefined;
}

function quoteGroundId(raw: unknown): string | undefined {
  const edge = record(raw);
  return record(edge?.neighbor)?.type === "quote" ? asNonEmpty(edge?.toId) : undefined;
}

async function loadOneQuoteGround(context: UiComponentContext, toId: string, signal: AbortSignal) {
  const fields = await readFoundFields(context, toId, signal);
  if (!fields || !asNonEmpty(fields["text"])) return undefined;
  const author = asNonEmpty(fields["author"]);
  return {
    toId,
    relationType: "grounded-in",
    ...(author ? { label: author } : {}),
    resolvedKind: "quote",
    resolvedEvidence: fields,
  };
}

async function loadQuoteGroundsForStatement(
  context: UiComponentContext,
  stmtId: string,
  signal: AbortSignal,
): Promise<readonly Record<string, unknown>[]> {
  const res = record(
    await context.invoke("graph.neighbors", { id: stmtId, direction: "out", relationTypes: ["grounded-in"] }, signal),
  );
  if (res?.status !== "found" || !Array.isArray(res.items)) return [];
  const ids = (res.items as unknown[]).flatMap((raw) => {
    const id = quoteGroundId(raw);
    return id ? [id] : [];
  });
  const loaded = await Promise.all(ids.map((id) => loadOneQuoteGround(context, id, signal)));
  return loaded.filter((item): item is NonNullable<typeof item> => item !== undefined);
}

function statementTargetId(raw: unknown): string | undefined {
  const edge = record(raw);
  return edge?.relationType === "has-statement" ? asNonEmpty(edge.toId) : undefined;
}

async function loadOneStatementRow(context: UiComponentContext, stmtId: string, signal: AbortSignal) {
  const statement = await readFoundFields(context, stmtId, signal);
  const grounds = statement ? await loadQuoteGroundsForStatement(context, stmtId, signal) : [];
  if (!statement || !grounds.length) return undefined;
  const blockId = asNonEmpty(statement["fragmentField"]);
  return { ...(blockId ? { blockId } : {}), statement, grounds };
}

async function loadStatementsFromGraph(
  context: UiComponentContext,
  edges: unknown,
  signal: AbortSignal,
): Promise<readonly unknown[]> {
  if (!Array.isArray(edges) || !context.operations.some((op) => op.name === "graph.show")) return [];
  const ids = (edges as unknown[]).flatMap((raw) => {
    const id = statementTargetId(raw);
    return id ? [id] : [];
  });
  const rows = await Promise.all(ids.map((id) => loadOneStatementRow(context, id, signal)));
  return rows.filter((row): row is NonNullable<typeof row> => row !== undefined);
}

async function loadBlocks(
  context: UiComponentContext,
  ref: ObjectRef,
  outgoingEdges: unknown,
  signal: AbortSignal,
): Promise<{ items: readonly UiBodyItem[]; statements: readonly unknown[] }> {
  const blockOps = context.operations.filter((op) => op.objectRole === "blocks");
  if (blockOps.length === 1 && blockOps[0]) {
    const result = record(await context.invoke(blockOps[0].name, { owner: ref }, signal));
    return { items: parseRawBodyItems(result), statements: Array.isArray(result?.statements) ? result.statements : [] };
  }
  return { items: [], statements: await loadStatementsFromGraph(context, outgoingEdges, signal) };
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

async function defaultEntityId(prefix: string, key: string): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify([key, null]));
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${hex}`;
}

function isSystemQuerySource(
  source: UiComponentContext["operations"][number] | undefined,
  entityType: string,
  slug: string,
): source is UiComponentContext["operations"][number] {
  return Boolean(source && source.owner !== entityType && slug.endsWith(`:${source.owner}`));
}

function readSystemQueryCandidate(
  schema: UiObjectSchema,
  rawSchema: Readonly<Record<string, unknown>>,
  entity: Readonly<Record<string, unknown>>,
) {
  const field = schema.selfEmbed && rawSchema["systemConfig"] === true ? schema.navigationSourceField : undefined;
  const sourceOp = field ? asNonEmpty(entity[field]) : undefined;
  const slug = asNonEmpty(entity["slug"]);
  const id = asNonEmpty(entity["id"]);
  return sourceOp && slug && id ? { sourceOp, slug, id } : undefined;
}

async function defaultQuerySourceOperation(
  context: UiComponentContext,
  schema: UiObjectSchema,
  rawSchema: Readonly<Record<string, unknown>>,
  entity: Readonly<Record<string, unknown>>,
): Promise<string | undefined> {
  const candidate = readSystemQueryCandidate(schema, rawSchema, entity);
  if (!candidate) return undefined;
  const { sourceOp, slug, id } = candidate;
  const source = context.operations.find((op) => op.name === sourceOp && op.collection?.detail);
  if (!isSystemQuerySource(source, schema.entityType, slug)) return undefined;
  return id === (await defaultEntityId(schema.entityType, slug)) ? source.name : undefined;
}

function resolveDisplayTitle(
  context: UiComponentContext,
  sourceOperation: unknown,
  entity: Readonly<Record<string, unknown>>,
  schema: UiObjectSchema,
  fallback: string,
): string {
  const source = context.operations.find((op) => op.name === sourceOperation);
  const collection = source?.collection;
  const localized = source ? lookupLabel(`entity.${source.owner}`, collection?.locales, "menu") : undefined;
  return localized ?? collection?.label ?? extractTitle(entity, schema.titleField, fallback);
}

const modelRevision = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const hasMissingDependencies = (value: unknown) => Array.isArray(value) && value.length > 0;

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
  titleSourceOperation?: unknown,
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
      title: resolveDisplayTitle(context, titleSourceOperation, tr.displayEntity, schema, ref.id),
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

function cardEdges(page: unknown) {
  const value = record(page);
  if (value?.status !== "found" || !Array.isArray(value.items)) throw new Error("unavailable");
  return (value.items as unknown[]).flatMap((item) => {
    const edge = record(item);
    if (!edge) return [];
    const neighbor = record(edge.neighbor);
    return [{ ...edge, targetType: neighbor?.type, label: neighbor?.title }];
  });
}

async function loadGraphEdges(context: UiComponentContext, id: string, signal: AbortSignal) {
  const edges: Readonly<Record<string, unknown>>[] = [];
  let cursor: string | undefined;
  do {
    const page = record(await context.invoke("graph.neighbors", { id, ...(cursor && { cursor }) }, signal));
    edges.push(...cardEdges(page));
    cursor = typeof page?.cursor === "string" ? page.cursor : undefined;
  } while (cursor);
  return edges;
}

function requiredGraphDependency(item: unknown) {
  const value = record(item);
  if (
    !value ||
    value.requiredForFillOnly === true ||
    typeof value.relationType !== "string" ||
    !Array.isArray(value.targets)
  )
    return;
  return { relation: value.relationType, targets: value.targets as unknown[] };
}

function missingGraphDependencies(schema: unknown, edges: readonly Readonly<Record<string, unknown>>[], id: string) {
  const raw = record(schema);
  const dependencies = record(raw?.dag)?.dependencies;
  if (!Array.isArray(dependencies)) return [];
  const required = record(record(raw?.relations)?.required);
  const keyEdge = record(raw?.keyEdge);
  return (dependencies as unknown[]).flatMap((item) => {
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

function graphEntity(shown: Readonly<Record<string, unknown>> | undefined, id: string) {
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
  schema: Promise<unknown>,
) {
  const shown = record(await context.invoke("graph.show", { id: ref.id, include: ["fields", "evidence"] }, signal));
  const entity = graphEntity(shown, ref.id);
  const [edges, rawSchema] = await Promise.all([loadGraphEdges(context, ref.id, signal), schema]);
  const { entityField, outgoingField, incomingField } = binding.detail;
  return {
    ...(entityField ? { [entityField]: entity } : entity),
    missingDependencies: missingGraphDependencies(rawSchema, edges, ref.id),
    ...(outgoingField ? { [outgoingField]: edges.filter((edge) => edge.fromId === ref.id) } : {}),
    ...(incomingField ? { [incomingField]: edges.filter((edge) => edge.toId === ref.id) } : {}),
  };
}

function loadObjectBlocks(
  context: UiComponentContext,
  ref: ObjectRef,
  parsed: { readonly schema: UiObjectSchema; readonly dObj: Readonly<Record<string, unknown>> },
  outgoingField: string | undefined,
  signal: AbortSignal,
) {
  if (!parsed.schema.acceptsBlocks) return Promise.resolve({ items: [], statements: [] });
  return loadBlocks(context, ref, outgoingField ? parsed.dObj[outgoingField] : undefined, signal);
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
      ? graphDetail(context, binding, ref, signal, schemaRequest)
      : context.invoke(binding.detail.operation, { [binding.detail.inputField]: ref.id }, signal),
  ]);
  const parsed = unwrapLoaded(schemaRaw, detailRaw, binding, ref);
  if (!parsed) throw new Error("unavailable");
  const prefix = binding.detail.operation.replace(/\.get$/, "");
  const [blocks, tr] = await Promise.all([
    loadObjectBlocks(context, ref, parsed, binding.detail.outgoingField, signal),
    loadObjectTranslation(context, prefix, ref.id, parsed.entity, parsed.rawSchema, readingLang, signal),
  ]);
  const titleSource =
    parsed.dObj["titleSourceOperation"] ??
    (await defaultQuerySourceOperation(context, parsed.schema, parsed.rawSchema, parsed.entity));
  return assembleModel(context, binding, ref, parsed, blocks, tr, titleSource);
}
