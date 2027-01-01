import type { GraphRow } from "@madarch/contract-graph";
import {
  effectiveIdPrefix,
  nextIdentifier,
  unpackCreate,
  withIdentifierLock,
  withGroundingRelation,
} from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
import {
  createRelationOps,
  describeCatalogSources,
  describeSchemaRelations,
  filterRelations,
  readSnapshot,
} from "@madarch/entity-runtime";
import {
  operationActor,
  type OperationContext,
  type OperationProvider,
  type OperationSpec,
} from "@madarch/contract-operations";
import { checkExternalKey } from "./external-key.ts";
import {
  createSchema,
  emptySchema,
  idSchema,
  searchSchema,
  updateSchema,
  listTasksSchema,
} from "./input.operation-schemas.ts";
import { buildTaskSummary, listTasks, projectTask, searchTasks } from "./query.ts";
import {
  TASK_CAUSE_TYPES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TYPE_RULE,
  createTask,
  normalizeTaskList,
  patchTask,
} from "./spec.ts";
import type { TaskEntity, TaskListFields } from "./spec.ts";
import { checkedScope, loadByIds, loadSnapshot, safeApply, settle, type EntityRuntime } from "./store.ts";
const normalizedTaskRule = { ...TASK_TYPE_RULE, relations: withGroundingRelation(TASK_TYPE_RULE) };
const entitySchema = () => ({
  ...normalizedTaskRule,
  createFields: { causeId: { type: "text", required: true } },
  directedRelations: describeSchemaRelations(normalizedTaskRule),
  catalogSources: describeCatalogSources(TASK_TYPE_RULE.sources),
});
function schemaOp(): OperationSpec {
  return {
    name: "task.schema",
    entityType: TASK_TYPE_RULE.entityType,
    entitySchema,
    description: "Return task entity type descriptor, allowed fields, enums, and relation rules",
    locales: { en: { title: "Task schema" }, ru: { title: "Схема задачи" } },
    permission: "task.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: () => Promise.resolve(entitySchema()),
  };
}
function getOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.get",
    description: "Get one task entity with outgoing and incoming graph relations",
    locales: { en: { title: "Read task" }, ru: { title: "Чтение задачи" } },
    permission: "task.read",
    inputSchema: idSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { id } = raw as { id: string };
      const entity = (await loadByIds<TaskEntity>(rt, ctx, "task", [`node:${id}`])).snapshot.entities.get(id);
      if (!entity) return null;
      const { snapshot } = await loadSnapshot<TaskEntity>(rt, ctx, "task", { edgeEndpointId: id });
      return {
        entity: projectTask(entity),
        outgoing: filterRelations(snapshot, { entityId: id, direction: "out", includeInactive: false }),
        incoming: filterRelations(snapshot, { entityId: id, direction: "in", includeInactive: false }),
      };
    },
  };
}
function listOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.list",
    description:
      "List tasks filtered by fields, tag, or outgoing relation (relatedTo and relationType, partOf, or milestone)",
    locales: { en: { title: "List tasks" }, ru: { title: "Список задач" } },
    permission: "task.read",
    inputSchema: listTasksSchema,
    inputExample: { partOf: "milestone-id", limit: 20, offset: 0 },
    mode: "read",
    collection: {
      enumFields: ["status", "priority"],
      schemaOperation: "task.schema",
      titleField: "title",
      idPrefix: TASK_TYPE_RULE.createIdPrefix,
      summaryField: "summary",
      locales,
      space: t("space"),
      label: t("label"),
      keyField: "identifier",
      columns: ["identifier", "title", "status", "priority", "updatedAt"],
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
    validate: (raw) => {
      normalizeTaskList(raw as TaskListFields);
      return true;
    },
    handler: (raw, ctx) => listTasks(rt, ctx, normalizeTaskList(raw as TaskListFields)),
  };
}
function searchOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.search",
    description: "Search tasks by case-insensitive substring match",
    locales: { en: { title: "Search tasks" }, ru: { title: "Поиск задач" } },
    permission: "task.read",
    inputSchema: searchSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const { query, limit } = raw as { query: string; limit?: number };
      return searchTasks((await loadSnapshot<TaskEntity>(rt, ctx, "task", true)).snapshot, query, limit ?? 50);
    },
  };
}
function summaryOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.summary",
    description: "Summarize Tasks counts and active relations touching them",
    locales: { en: { title: "Task summary" }, ru: { title: "Сводка задач" } },
    permission: "task.read",
    inputSchema: emptySchema,
    mode: "read",
    handler: async (_raw, ctx) =>
      buildTaskSummary((await loadSnapshot<TaskEntity>(rt, ctx, "task")).snapshot, TASK_STATUSES, TASK_PRIORITIES),
  };
}
function causeEdge(entity: TaskEntity, causeId: string) {
  return {
    kind: "edge",
    value: {
      id: `implements:${entity.id}:${causeId}`,
      relationType: "implements",
      fromId: entity.id,
      toId: causeId,
      active: true,
      createdAt: entity.createdAt,
      updatedAt: entity.updatedAt,
      updatedBy: entity.updatedBy,
      version: 1,
    },
  } as const;
}

async function taskIdentifier(rt: EntityRuntime, ctx: OperationContext) {
  const prefix = effectiveIdPrefix(TASK_TYPE_RULE.createIdPrefix, "task", ctx, rt.idPrefixes);
  const { snapshot } = await loadSnapshot<TaskEntity>(rt, ctx, "task", true);
  return nextIdentifier(
    prefix ?? TASK_TYPE_RULE.createIdPrefix,
    [...snapshot.entities.values()].map((t) => t.identifier),
  );
}

async function writeTask(
  rt: EntityRuntime,
  ctx: OperationContext,
  input: ReturnType<typeof unpackCreate>,
  needsId: boolean,
) {
  const { causeId, ...fields } = input.data;
  if (typeof causeId !== "string" || !causeId) throw new Error("Task creation requires causeId");
  const data = needsId ? { ...fields, identifier: await taskIdentifier(rt, ctx) } : fields;
  const entity = createTask(data, input.id, operationActor(ctx), rt.now());
  const { scope, signal, snapshot } = await loadByIds<TaskEntity>(rt, ctx, "task", [`node:${entity.id}`]);
  if (snapshot.nodeIds.has(entity.id)) throw new Error(`Entity already exists: ${entity.id}`);
  await checkExternalKey(rt, ctx, entity);
  const causes = await readSnapshot(
    rt.backend,
    scope,
    signal,
    rt.maxPages,
    { ids: [`node:${causeId}`] },
    ctx.principal.types,
  );
  const target = causes.nodes.get(causeId);
  if (!TASK_CAUSE_TYPES.some((type) => type === target?.entityType)) {
    throw new Error(`Task cause must be an existing ${TASK_CAUSE_TYPES.join(", ")}`);
  }
  const res = await safeApply(
    rt.backend,
    scope,
    input.requestId,
    [{ kind: "node", value: entity }, causeEdge(entity, causeId)],
    signal,
  );
  return settle(res.outcome, { entity });
}

function createOp(rt: EntityRuntime): OperationSpec {
  return {
    name: "task.create",
    universalWrite: "create",
    description: "Create a task and link its cause in the current graph",
    locales: { en: { title: "Create task" }, ru: { title: "Создание задачи" } },
    permission: "task.write",
    inputSchema: createSchema,
    mode: "write",
    handler: (raw, ctx) => {
      const input = unpackCreate(raw);
      checkedScope(rt, ctx);
      const needsId = typeof input.data["identifier"] !== "string" || !input.data["identifier"].trim();
      const run = () => writeTask(rt, ctx, input, needsId);
      return needsId ? withIdentifierLock(rt.backend, ctx, "task", run) : run();
    },
  };
}
function updateOp(rt: EntityRuntime): OperationSpec & { readonly recordAction: "update" } {
  return {
    name: "task.update",
    recordAction: "update",
    universalWrite: "update",
    description: "Update fields of an existing task entity while preserving identity and history",
    locales: { en: { title: "Update task" }, ru: { title: "Изменение задачи" } },
    permission: "task.write",
    inputSchema: updateSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as {
        requestId: string;
        id: string;
        expectedVersion?: number;
        patch: GraphRow;
      };
      const { scope, signal, snapshot } = await loadByIds<TaskEntity>(rt, ctx, "task", [`node:${input.id}`]);
      const existing = snapshot.entities.get(input.id);
      const { id, expectedVersion, patch, requestId } = input;
      const condition =
        expectedVersion === undefined ? undefined : { id, expectedVersion, observedVersion: existing?.version, patch };
      if (condition?.observedVersion !== expectedVersion)
        return safeApply(rt.backend, scope, requestId, [], signal, condition);
      if (!existing) throw new Error(`Task not found: ${id}`);
      const entity = patchTask(existing, patch, operationActor(ctx), rt.now());
      await checkExternalKey(rt, ctx, entity, existing.id);
      const res = await safeApply(rt.backend, scope, requestId, [{ kind: "node", value: entity }], signal, condition);
      return condition ? res : settle(res.outcome, { entity });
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
      { locales, edgeId: (r, f, t) => `${r}:${f}:${t}` },
    ),
  ];
  return Object.freeze({
    owner: "task",
    prefix: "task",
    entityType: TASK_TYPE_RULE.entityType,
    entitySchema,
    operations: Object.freeze(
      ops.map((spec) =>
        Object.freeze({ ...spec, entityKind: TASK_TYPE_RULE.kind, entityType: TASK_TYPE_RULE.entityType }),
      ),
    ),
  });
}
