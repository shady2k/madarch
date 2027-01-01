import type { GraphRow } from "@madarch/contract-graph";
import {
  buildNodeListQuery,
  describeRelationEndpoints,
  effectiveIdPrefix,
  nextIdentifier,
  readNodePage,
  readOrderedList,
  unpackCreate,
  withIdentifierLock,
  withPage,
} from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
import {
  createRelationOps,
  describeCatalogSources,
  describeSchemaRelations,
  filterRelations,
  withGroundingRelation,
} from "@madarch/entity-runtime";
import {
  operationActor,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
} from "@madarch/contract-operations";
import { preservesDet } from "./meta.ts";
import {
  createSchema,
  emptySchema,
  idSchema,
  searchSchema,
  updateSchema,
  listAdrsSchema,
} from "./input.operation-schemas.ts";
import {
  ADR_TYPE_RULE,
  buildAdrSummary,
  createAdr,
  matchesAdr,
  patchAdr,
  searchAdrs,
  type AdrEntity,
  type AdrListInput,
} from "./spec.ts";
import { isEntity, checkedScope, loadByIds, loadSnapshot, safeApply, settle, type EntityRuntime } from "./store.ts";
import { upsertOp } from "./upsert.ts";
import { relationId } from "./relation-id.ts";
const normalizedAdrRule = { ...ADR_TYPE_RULE, relations: withGroundingRelation(ADR_TYPE_RULE) };
const entitySchema = () => ({
  ...normalizedAdrRule,
  directedRelations: describeSchemaRelations(normalizedAdrRule),
  catalogSources: describeCatalogSources(ADR_TYPE_RULE.sources),
});
const schemaOp = (): OperationSpec => ({
  name: "adr.schema",
  entityType: "adr",
  description: "Return adr schema",
  locales: { en: { title: "ADR schema" }, ru: { title: "Схема ADR" } },
  permission: "adr.read",
  inputSchema: emptySchema,
  mode: "read",
  entitySchema,
  handler: () => Promise.resolve(entitySchema()),
});
const getOp = (rt: EntityRuntime): OperationSpec => ({
  name: "adr.get",
  description: "Get adr",
  locales: { en: { title: "Read ADR" }, ru: { title: "Чтение ADR" } },
  permission: "adr.read",
  inputSchema: idSchema,
  mode: "read",
  handler: async (raw, ctx) => {
    const id = (raw as { id: string }).id;
    const entity = (await loadByIds<AdrEntity>(rt, ctx, "adr", [`node:${id}`])).snapshot.entities.get(id);
    if (!entity) return null;
    const { snapshot, scope, signal } = await loadSnapshot<AdrEntity>(rt, ctx, "adr", { edgeEndpointId: id });
    const { outgoing, incoming } = await describeRelationEndpoints(
      rt.backend,
      scope,
      signal,
      filterRelations(snapshot, { entityId: id, direction: "out", includeInactive: false }),
      filterRelations(snapshot, { entityId: id, direction: "in", includeInactive: false }),
      ctx.principal.types,
    );
    return { entity, outgoing, incoming };
  },
});
function adrListFilter(input: Partial<AdrListInput>) {
  const items = [
    ...(input.status !== undefined ? [{ op: "eq" as const, field: "status", value: input.status }] : []),
    ...(input.identifier !== undefined ? [{ op: "eq" as const, field: "identifier", value: input.identifier }] : []),
  ];
  return items.length ? { op: "and" as const, items } : undefined;
}
async function listEntities(rt: EntityRuntime, raw: Partial<AdrListInput>, ctx: OperationContext) {
  const input = withPage(raw);
  const access = checkedScope(rt, ctx);
  const types = ctx.principal.types;
  if (types && !types.includes("*") && !types.includes("adr")) return { items: [], total: 0 };
  if (rt.backend.queryNodes && input.tag === undefined) {
    const query = buildNodeListQuery("adr", input, adrListFilter(input));
    const result = await readNodePage<AdrEntity>(rt.backend, access, query);
    rt.assertActive();
    return result;
  }
  const result = await readOrderedList(
    rt.backend,
    access,
    { nodeType: "adr", limit: rt.pageSize },
    rt.maxPages,
    input,
    (node) => (isEntity<AdrEntity>(node, "adr") && matchesAdr(node, input) ? node : undefined),
  );
  rt.assertActive();
  return result;
}
const listOp = (rt: EntityRuntime): OperationSpec => ({
  name: "adr.list",
  description: "List adrs filtered by type-specific fields or tag",
  locales: { en: { title: "List ADRs" }, ru: { title: "Список ADR" } },
  permission: "adr.read",
  inputSchema: listAdrsSchema,
  mode: "read",
  collection: {
    enumFields: ["status"],
    schemaOperation: "adr.schema",
    titleField: "title",
    idPrefix: ADR_TYPE_RULE.createIdPrefix,
    summaryField: "summary",
    locales,
    space: t("space"),
    label: t("label"),
    keyField: "identifier",
    badgeColumns: ["status"],
    columns: ["identifier", "title", "status", "date", "updatedAt"],
    detail: {
      operation: "adr.get",
      idField: "id",
      inputField: "id",
      entityField: "entity",
      titleField: "title",
      outgoingField: "outgoing",
      incomingField: "incoming",
    },
    fields: { context: "markdown", decision: "markdown", consequences: "markdown" },
  },
  handler: (raw, ctx) => listEntities(rt, raw as Partial<AdrListInput>, ctx),
});
const searchOp = (rt: EntityRuntime): OperationSpec => ({
  name: "adr.search",
  description: "Search adrs",
  locales: { en: { title: "Search ADRs" }, ru: { title: "Поиск ADR" } },
  permission: "adr.read",
  inputSchema: searchSchema,
  mode: "read",
  handler: async (raw, ctx) =>
    searchAdrs(
      (await loadSnapshot<AdrEntity>(rt, ctx, "adr", true)).snapshot,
      (raw as { query: string }).query,
      (raw as { limit?: number }).limit ?? 50,
    ),
});
const summaryOp = (rt: EntityRuntime): OperationSpec => ({
  name: "adr.summary",
  description: "Summarize ADRs",
  locales: { en: { title: "ADR summary" }, ru: { title: "Сводка ADR" } },
  permission: "adr.read",
  inputSchema: emptySchema,
  mode: "read",
  handler: async (_r, ctx) => buildAdrSummary((await loadSnapshot<AdrEntity>(rt, ctx, "adr")).snapshot),
});
function createOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.create",
    entityType: "adr",
    universalWrite: "create",
    description: "Create adr",
    locales: { en: { title: "Create ADR" }, ru: { title: "Создание ADR" } },
    permission: "adr.write",
    inputSchema: createSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const i = unpackCreate(raw);
      checkedScope(rt, ctx);
      const run = async () => {
        let data = i.data;
        if (typeof data["identifier"] !== "string" || !data["identifier"].trim()) {
          const prefix = effectiveIdPrefix(ADR_TYPE_RULE.createIdPrefix, "adr", ctx, rt.idPrefixes);
          const all = (await loadSnapshot<AdrEntity>(rt, ctx, "adr", true)).snapshot;
          const identifier = nextIdentifier(
            prefix ?? ADR_TYPE_RULE.createIdPrefix,
            [...all.entities.values()].map((a) => a.identifier),
          );
          data = { ...data, identifier };
        }
        const entity = createAdr(data, i.id, operationActor(ctx), rt.now());
        const { scope, signal, snapshot } = await loadByIds<AdrEntity>(rt, ctx, "adr", [`node:${entity.id}`]);
        if (snapshot.nodeIds.has(entity.id)) throw new Error(`Entity already exists: ${entity.id}`);
        return settle(
          (await safeApply(rt.backend, scope, i.requestId, [{ kind: "node", value: entity }], signal)).outcome,
          { entity },
        );
      };
      const needsId = typeof i.data["identifier"] !== "string" || !i.data["identifier"].trim();
      return needsId ? withIdentifierLock(rt.backend, ctx, "adr", run) : run();
    },
  };
}
function updateOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "adr.update",
    entityType: "adr",
    universalWrite: "update",
    description: "Update adr",
    locales: { en: { title: "Update ADR" }, ru: { title: "Изменение ADR" } },
    permission: "adr.write",
    inputSchema: updateSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const i = raw as {
        requestId: string;
        id: string;
        expectedVersion?: number;
        patch: GraphRow;
      };
      const { scope, signal, snapshot } = await loadByIds<AdrEntity>(rt, ctx, "adr", [`node:${i.id}`]);
      const ex = snapshot.entities.get(i.id);
      const { id, expectedVersion, patch, requestId } = i;
      const condition =
        expectedVersion === undefined ? undefined : { id, expectedVersion, observedVersion: ex?.version, patch };
      if (condition?.observedVersion !== expectedVersion)
        return safeApply(rt.backend, scope, requestId, [], signal, condition);
      if (!ex) throw new Error(`Adr not found: ${id}`);
      if (preservesDet(ex, patch))
        return condition
          ? safeApply(rt.backend, scope, requestId, [], signal, condition)
          : settle("committed", { entity: ex, unchanged: true });
      const entity = patchAdr(ex, patch, operationActor(ctx), rt.now());
      return safeApply(rt.backend, scope, requestId, [{ kind: "node", value: entity }], signal, condition).then(
        (res) => (condition ? res : settle(res.outcome, { entity })),
      );
    },
  };
}
export function buildProvider(rt: EntityRuntime): OperationProvider {
  const runtime = {
    graph: rt.backend,
    scope: (c: OperationContext) => {
      rt.assertActive();
      return rt.resolveScope(c);
    },
    signal: rt.lifecycle,
    now: rt.now,
    maxPages: rt.maxPages,
    pageSize: rt.pageSize,
  };
  const ops = [
    schemaOp(),
    getOp(rt),
    listOp(rt),
    searchOp(rt),
    summaryOp(rt),
    createOp(rt),
    upsertOp(rt),
    updateOp(rt),
    ...createRelationOps(runtime, ADR_TYPE_RULE, { locales, edgeId: relationId, deletable: true }),
  ];
  return Object.freeze({
    owner: "adr",
    prefix: "adr",
    operations: Object.freeze(ops.map((s) => Object.freeze({ ...s, entityKind: ADR_TYPE_RULE.kind }))),
  });
}
