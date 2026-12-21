import { locales, t } from "./messages.ts";
import { createRelationOps, filterRelations, safeApply } from "@madarch/entity-runtime";
import type { Query } from "@madarch/contract-graph";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { assertUniqueExternalKey } from "./external-key.ts";
import { createSchema, emptySchema, idSchema, searchSchema, updateSchema } from "./schemas.ts";
import { buildTaskSummary, listTasks, searchTasks } from "./query.ts";
import { TASK_PRIORITIES, TASK_STATUSES, TASK_TYPE_RULE, createTask, listTasksSchema, patchTask } from "./spec.ts";
import type { TaskEntity, TaskListInput } from "./spec.ts";
import { checkedScope, loadByIds, loadSnapshot, settle, type EntityRuntime } from "./store.ts";
function schemaOp(): OperationSpec {
  return {
    name: "task.schema",
    description: "Return task entity type descriptor, allowed fields, enums, and relation rules",
    permission: "task.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: () => Promise.resolve(TASK_TYPE_RULE),
  };
}
const extKeyQuery = (entity: TaskEntity): Query => ({
  nodeType: "task",
  nodeFields: [
    { field: "tracker", value: entity.tracker ?? "", ignoreCase: true },
    { field: "externalKey", value: entity.externalKey ?? "" },
  ],
});
function getOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.get",
    description: "Get one task entity with outgoing and incoming graph relations",
    permission: "task.read",
    inputSchema: idSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { id } = raw as { id: string };
      const entity = (await loadByIds<TaskEntity>(rt, ctx, "task", [`node:${id}`])).snapshot.entities.get(id);
      if (!entity) return null;
      const { snapshot } = await loadSnapshot<TaskEntity>(rt, ctx, "task", { edgeEndpointId: id });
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
    name: "task.list",
    description: "List tasks filtered by fields, tag, or outgoing relation (relatedTo and relationType, or partOf)",
    permission: "task.read",
    inputSchema: listTasksSchema,
    inputExample: { partOf: "milestone-id", limit: 20, offset: 0 },
    mode: "read",
    collection: {
      locales,
      space: t("space"),
      label: t("label"),
      columns: ["title", "status", "priority"],
      detail: {
        operation: "task.get",
        idField: "id",
        inputField: "id",
        entityField: "entity",
        titleField: "title",
        outgoingField: "outgoing",
        incomingField: "incoming",
      },
      fields: { summary: "markdown" },
    },
    handler: (raw, ctx) => listTasks(rt, ctx, raw as TaskListInput),
  };
}
function searchOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.search",
    description: "Search tasks by case-insensitive substring match",
    permission: "task.read",
    inputSchema: searchSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { query, limit } = raw as { query: string; limit: number };
      return searchTasks((await loadSnapshot<TaskEntity>(rt, ctx, "task", true)).snapshot, query, limit);
    },
  };
}
function summaryOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.summary",
    description: "Summarize Tasks counts and active relations touching them",
    permission: "task.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: async (_raw, ctx) =>
      buildTaskSummary((await loadSnapshot<TaskEntity>(rt, ctx, "task")).snapshot, TASK_STATUSES, TASK_PRIORITIES),
  };
}
function createOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.create",
    description: "Create a new task entity in the current graph",
    permission: "task.write",
    inputSchema: createSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as { requestId: string; id?: string; data: Readonly<Record<string, unknown>> };
      checkedScope(rt, ctx);
      const entity = createTask(input.data, input.id, ctx.principal.id, rt.now());
      const { scope, signal, snapshot } = await loadByIds<TaskEntity>(rt, ctx, "task", [`node:${entity.id}`]);
      if (snapshot.nodeIds.has(entity.id)) throw new Error(`Entity already exists: ${entity.id}`);
      if (entity.tracker !== undefined && entity.externalKey !== undefined)
        assertUniqueExternalKey(
          (await loadSnapshot<TaskEntity>(rt, ctx, "task", extKeyQuery(entity))).snapshot,
          entity,
        );
      const res = await safeApply(rt.backend, scope, input.requestId, [{ kind: "node", value: entity }], signal);
      return settle(res.outcome, { entity });
    },
  };
}
function updateOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.update",
    description: "Update fields of an existing task entity while preserving identity and history",
    permission: "task.write",
    inputSchema: updateSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as { requestId: string; id: string; patch: Readonly<Record<string, unknown>> };
      const { scope, signal, snapshot } = await loadByIds<TaskEntity>(rt, ctx, "task", [`node:${input.id}`]);
      const existing = snapshot.entities.get(input.id);
      if (!existing) throw new Error(`Task not found: ${input.id}`);
      const entity = patchTask(existing, input.patch, ctx.principal.id, rt.now());
      if (entity.tracker !== undefined && entity.externalKey !== undefined) {
        const dup = (await loadSnapshot<TaskEntity>(rt, ctx, "task", extKeyQuery(entity))).snapshot;
        assertUniqueExternalKey(dup, entity, existing.id);
      }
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
      TASK_TYPE_RULE,
      { edgeId: (r, f, t) => `${r}:${f}:${t}` },
    ),
  ];
  return Object.freeze({
    owner: "task",
    prefix: "task",
    operations: Object.freeze(ops.map((spec) => Object.freeze({ ...spec, entityKind: TASK_TYPE_RULE.kind }))),
  });
}
