import { createRelationOps, entityId, filterRelations, keyRelation } from "@madarch/entity-runtime";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { createSchema, emptySchema, idSchema, searchSchema, updateSchema } from "./schemas.ts";
import {
  COMPONENT_TYPE_RULE,
  COMPONENT_SERVICE_KEY,
  buildComponentSummary,
  createComponent,
  filterComponents,
  listComponentsSchema,
  patchComponent,
  searchComponents,
  type ComponentEntity,
  type ComponentListInput,
} from "./spec.ts";
import { loadSnapshot, safeApply, settle, type EntityRuntime } from "./store.ts";
function schemaOp(): OperationSpec {
  return {
    name: "component.schema",
    description: "Return component entity type descriptor, allowed fields, enums, and relation rules",
    permission: "component.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: () => Promise.resolve(COMPONENT_TYPE_RULE),
  };
}
function getOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.get",
    description: "Get one component entity with outgoing and incoming graph relations",
    permission: "component.read",
    inputSchema: idSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { id } = raw as { id: string };
      const { snapshot } = await loadSnapshot<ComponentEntity>(rt, ctx, "component");
      const entity = snapshot.entities.get(id);
      if (!entity) return null;
      return {
        entity,
        outgoing: filterRelations(snapshot, { entityId: id, direction: "out", includeInactive: false }),
        incoming: filterRelations(snapshot, { entityId: id, direction: "in", includeInactive: false }),
      };
    },
  };
}
function listOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.list",
    description: "List components filtered by type-specific fields or tag",
    permission: "component.read",
    inputSchema: listComponentsSchema,
    mode: "read",
    collection: {
      space: "Entities",
      label: "Components",
      columns: ["title", "componentKind"],
      detail: {
        operation: "component.get",
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
        outgoingField: "outgoing",
        incomingField: "incoming",
      },
    },
    handler: async (raw, ctx) =>
      filterComponents((await loadSnapshot<ComponentEntity>(rt, ctx, "component")).snapshot, raw as ComponentListInput),
  };
}
function searchOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.search",
    description: "Search components by case-insensitive substring match",
    permission: "component.read",
    inputSchema: searchSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { query, limit } = raw as { query: string; limit: number };
      return searchComponents((await loadSnapshot<ComponentEntity>(rt, ctx, "component")).snapshot, query, limit);
    },
  };
}
function summaryOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.summary",
    description: "Summarize Components counts and active relations touching them",
    permission: "component.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: async (_raw, ctx) =>
      buildComponentSummary((await loadSnapshot<ComponentEntity>(rt, ctx, "component")).snapshot),
  };
}
function createOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.create",
    description: "Create a new component entity in the current graph",
    permission: "component.write",
    inputSchema: createSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as { requestId: string; id?: string; data: Readonly<Record<string, unknown>> };
      const { scope, signal, snapshot } = await loadSnapshot<ComponentEntity>(rt, ctx, "component");
      const ownerId = input.data["ownerId"];
      if (typeof ownerId !== "string" || snapshot.nodes.get(ownerId)?.entityType !== "service") {
        throw new Error("Expected a service owner for c4.component");
      }
      const id = await entityId("component", [input.data["name"] ?? input.data["title"], ownerId]);
      if (input.id !== undefined && input.id !== id) throw new Error("Component id is derived from its key");
      const entity = createComponent(input.data, id, ctx.principal.id, rt.now());
      if (snapshot.nodeIds.has(entity.id)) throw new Error(`Entity already exists: ${entity.id}`);
      const relation = await keyRelation(COMPONENT_SERVICE_KEY, id, ownerId, entity);
      const res = await safeApply(
        rt.backend,
        scope,
        input.requestId,
        [
          { kind: "node", value: entity },
          { kind: "edge", value: relation },
        ],
        signal,
      );
      return settle(res.outcome, { entity });
    },
  };
}
function updateOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "component.update",
    description: "Update fields of an existing component entity while preserving identity and history",
    permission: "component.write",
    inputSchema: updateSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as { requestId: string; id: string; patch: Readonly<Record<string, unknown>> };
      const { scope, signal, snapshot } = await loadSnapshot<ComponentEntity>(rt, ctx, "component");
      const existing = snapshot.entities.get(input.id);
      if (!existing) throw new Error(`Component not found: ${input.id}`);
      const entity = patchComponent(existing, input.patch, ctx.principal.id, rt.now());
      const res = await safeApply(rt.backend, scope, input.requestId, [{ kind: "node", value: entity }], signal);
      return settle(res.outcome, { entity });
    },
  };
}
export function buildProvider(rt: EntityRuntime): OperationProvider {
  const ops = [
    schemaOp(),
    getOp(rt),
    listOp(rt),
    searchOp(rt),
    summaryOp(rt),
    createOp(rt),
    updateOp(rt),
    ...createRelationOps(
      {
        graph: rt.backend,
        scope: (c: OperationContext) => {
          rt.assertActive();
          return rt.resolveScope(c);
        },
        signal: rt.lifecycle,
        now: rt.now,
        maxPages: rt.maxPages,
        pageSize: rt.pageSize,
      },
      COMPONENT_TYPE_RULE,
      { edgeId: (r, f, t) => `${r}:${f}:${t}` },
    ),
  ];
  return Object.freeze({
    owner: "component",
    prefix: "component",
    operations: Object.freeze(ops.map((spec) => Object.freeze({ ...spec, entityKind: COMPONENT_TYPE_RULE.kind }))),
  });
}
