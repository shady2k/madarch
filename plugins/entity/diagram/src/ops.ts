import type { GraphRow } from "@madarch/contract-graph";
import { buildNodeListQuery, readNodePage, readOrderedList, unpackCreate, withPage } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
import {
  createRelationOps,
  describeCatalogSources,
  describeSchemaRelations,
  filterRelations,
} from "@madarch/entity-runtime";
import {
  operationActor,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
} from "@madarch/contract-operations";
import {
  createSchema,
  emptySchema,
  idSchema,
  searchSchema,
  updateSchema,
  listDiagramsSchema,
} from "./input.operation-schemas.ts";
import {
  DIAGRAM_TYPE_RULE,
  buildDiagramSummary,
  createDiagram,
  matchesDiagram,
  patchDiagram,
  projectDiagram,
  searchDiagrams,
  type DiagramEntity,
  type DiagramListInput,
} from "./spec.ts";
import { isEntity, checkedScope, loadByIds, loadSnapshot, safeApply, settle, type EntityRuntime } from "./store.ts";
const entitySchema = () => ({
  ...DIAGRAM_TYPE_RULE,
  directedRelations: describeSchemaRelations(DIAGRAM_TYPE_RULE),
  catalogSources: describeCatalogSources(DIAGRAM_TYPE_RULE.sources),
});
function schemaOp(): OperationSpec {
  return {
    name: "diagram.schema",
    entityType: "diagram",
    description: "Return diagram entity type descriptor, allowed fields, enums, and relation rules",
    locales: { en: { title: "Diagram schema" }, ru: { title: "Схема диаграммы" } },
    permission: "diagram.read",
    inputSchema: emptySchema,
    mode: "read",
    entitySchema,
    handler: () => Promise.resolve(entitySchema()),
  };
}
function getOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "diagram.get",
    description: "Get one diagram entity with outgoing and incoming graph relations",
    locales: { en: { title: "Read diagram" }, ru: { title: "Чтение диаграммы" } },
    permission: "diagram.read",
    inputSchema: idSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { id } = raw as { id: string };
      const entity = (await loadByIds<DiagramEntity>(rt, ctx, "diagram", [`node:${id}`])).snapshot.entities.get(id);
      if (!entity) return null;
      const { snapshot } = await loadSnapshot<DiagramEntity>(rt, ctx, "diagram", { edgeEndpointId: id });
      return {
        entity: projectDiagram(entity),
        outgoing: filterRelations(snapshot, { entityId: id, direction: "out", includeInactive: false }),
        incoming: filterRelations(snapshot, { entityId: id, direction: "in", includeInactive: false }),
      };
    },
  };
}
async function listEntities(rt: EntityRuntime, raw: Partial<DiagramListInput>, ctx: OperationContext) {
  const input = withPage(raw);
  const access = checkedScope(rt, ctx);
  const types = ctx.principal.types;
  if (types && !types.includes("*") && !types.includes("diagram")) return { items: [], total: 0 };
  if (rt.backend.queryNodes && input.tag === undefined) {
    const extraFilter =
      input.format !== undefined ? { op: "eq" as const, field: "format", value: input.format } : undefined;
    const query = buildNodeListQuery("diagram", input, extraFilter);
    const result = await readNodePage<DiagramEntity>(rt.backend, access, query);
    rt.assertActive();
    return result;
  }
  const result = await readOrderedList(
    rt.backend,
    access,
    { nodeType: "diagram", limit: rt.pageSize },
    rt.maxPages,
    input,
    (node) => (isEntity<DiagramEntity>(node, "diagram") && matchesDiagram(node, input) ? node : undefined),
  );
  rt.assertActive();
  return result;
}
function listOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "diagram.list",
    description: "List diagrams filtered by type-specific fields or tag",
    locales: { en: { title: "List diagrams" }, ru: { title: "Список диаграмм" } },
    permission: "diagram.read",
    inputSchema: listDiagramsSchema,
    mode: "read",
    collection: {
      enumFields: ["format"],
      schemaOperation: "diagram.schema",
      titleField: "title",
      summaryField: "summary",
      locales,
      space: t("space"),
      label: t("label"),
      columns: ["title", "format"],
      detail: {
        operation: "diagram.get",
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
        outgoingField: "outgoing",
        incomingField: "incoming",
      },
      fields: { description: "markdown", content: "mermaid" },
    },
    handler: (raw, ctx) => listEntities(rt, raw as Partial<DiagramListInput>, ctx),
  };
}
function searchOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "diagram.search",
    description: "Search diagrams by case-insensitive substring match",
    locales: { en: { title: "Search diagrams" }, ru: { title: "Поиск диаграмм" } },
    permission: "diagram.read",
    inputSchema: searchSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { query, limit } = raw as { query: string; limit?: number };
      return searchDiagrams((await loadSnapshot<DiagramEntity>(rt, ctx, "diagram", true)).snapshot, query, limit ?? 50);
    },
  };
}
function summaryOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "diagram.summary",
    description: "Summarize Diagrams counts and active relations touching them",
    locales: { en: { title: "Diagram summary" }, ru: { title: "Сводка диаграмм" } },
    permission: "diagram.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: async (_raw, ctx) => buildDiagramSummary((await loadSnapshot<DiagramEntity>(rt, ctx, "diagram")).snapshot),
  };
}
function createOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "diagram.create",
    description: "Create a new diagram entity in the current graph",
    locales: { en: { title: "Create diagram" }, ru: { title: "Создание диаграммы" } },
    permission: "diagram.write",
    inputSchema: createSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = unpackCreate(raw);
      checkedScope(rt, ctx);
      const entity = createDiagram(input.data, input.id, operationActor(ctx), rt.now());
      const { scope, signal, snapshot } = await loadByIds<DiagramEntity>(rt, ctx, "diagram", [`node:${entity.id}`]);
      if (snapshot.nodeIds.has(entity.id)) throw new Error(`Entity already exists: ${entity.id}`);
      const res = await safeApply(rt.backend, scope, input.requestId, [{ kind: "node", value: entity }], signal);
      return settle(res.outcome, { entity });
    },
  };
}
function updateOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "diagram.update",
    description: "Update fields of an existing diagram entity while preserving identity and history",
    locales: { en: { title: "Update diagram" }, ru: { title: "Изменение диаграммы" } },
    permission: "diagram.write",
    inputSchema: updateSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as {
        requestId: string;
        id: string;
        expectedVersion?: number;
        patch: GraphRow;
      };
      const { scope, signal, snapshot } = await loadByIds<DiagramEntity>(rt, ctx, "diagram", [`node:${input.id}`]);
      const existing = snapshot.entities.get(input.id);
      const { id, expectedVersion, patch, requestId } = input;
      const condition =
        expectedVersion === undefined ? undefined : { id, expectedVersion, observedVersion: existing?.version, patch };
      if (condition?.observedVersion !== expectedVersion)
        return safeApply(rt.backend, scope, requestId, [], signal, condition);
      if (!existing) throw new Error(`Diagram not found: ${id}`);
      const entity = patchDiagram(existing, patch, operationActor(ctx), rt.now());
      const res = await safeApply(rt.backend, scope, requestId, [{ kind: "node", value: entity }], signal, condition);
      return condition ? res : settle(res.outcome, { entity });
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
    updateOp(rt),
    ...createRelationOps(runtime, DIAGRAM_TYPE_RULE, {
      locales,
      edgeId: (r, f, t) => `${r}:${f}:${t}`,
      deletable: true,
    }),
  ];
  return Object.freeze({
    owner: "diagram",
    prefix: "diagram",
    operations: Object.freeze(ops.map((spec) => Object.freeze({ ...spec, entityKind: DIAGRAM_TYPE_RULE.kind }))),
  });
}
