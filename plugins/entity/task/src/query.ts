import type { OperationContext } from "@madarch/contract-operations";
import { buildNodeListQuery, countActiveRelations, readNodePage, readView } from "@madarch/entity-runtime";
import {
  RELATION_TYPES,
  checkedScope,
  initCounts,
  loadByIds,
  loadSnapshot,
  type EntityRuntime,
  type EntitySnapshot,
} from "./store.ts";
import type { TaskEntity, TaskListInput, TaskPriority, TaskStatus } from "./spec.ts";

function matchesRef(task: TaskEntity, input: TaskListInput): boolean {
  const trOk = input.tracker === undefined || task.tracker?.trim().toLowerCase() === input.tracker.trim().toLowerCase();
  return trOk && (input.externalKey === undefined || task.externalKey?.trim() === input.externalKey.trim());
}
const matchesMeta = (t: TaskEntity, i: TaskListInput): boolean =>
  (i.status === undefined || t.status === i.status) &&
  (i.priority === undefined || t.priority === i.priority) &&
  (i.assignee === undefined || t.assignee === i.assignee) &&
  (i.identifier === undefined || t.identifier === i.identifier);
const matchesTask = (t: TaskEntity, i: TaskListInput): boolean =>
  matchesMeta(t, i) && matchesRef(t, i) && (i.tag === undefined || t.tags.includes(i.tag));

const TASK_VIEW = { idPrefix: "TASK", summaryField: "summary" } as const;
export function projectTask(t: TaskEntity) {
  return readView(TASK_VIEW, { ...t });
}
function filterTasks(snapshot: EntitySnapshot<TaskEntity>, input: TaskListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((t) => matchesTask(t, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(input.offset, input.offset + input.limit).map(projectTask), total: matched.length };
}
const taskText = (t: TaskEntity) =>
  [
    t.id,
    t.identifier ?? "",
    t.title,
    t.summary ?? "",
    t.body ?? "",
    ...t.tags,
    t.status,
    t.priority,
    t.assignee ?? "",
    t.tracker ?? "",
    t.externalKey ?? "",
  ].join("\n");

export function searchTasks(snapshot: EntitySnapshot<TaskEntity>, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matched = [...snapshot.entities.values()]
    .filter((t) => taskText(t).toLowerCase().includes(needle))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(0, limit).map(projectTask), total: matched.length };
}
export function buildTaskSummary(
  snapshot: EntitySnapshot<TaskEntity>,
  statuses: readonly TaskStatus[],
  priorities: readonly TaskPriority[],
) {
  const [byStatus, byPriority] = [initCounts(statuses), initCounts(priorities)];
  for (const task of snapshot.entities.values()) {
    byStatus[task.status] += 1;
    byPriority[task.priority] += 1;
  }
  return {
    entityType: "task",
    total: snapshot.entities.size,
    byStatus,
    byPriority,
    activeRelationsByType: countActiveRelations(snapshot, RELATION_TYPES),
  };
}
export async function listTasks(rt: EntityRuntime, ctx: OperationContext, input: TaskListInput) {
  const raw = input as TaskListInput & Readonly<Record<string, unknown>>;
  if (rt.backend.queryNodes) {
    const access = checkedScope(rt, ctx);
    const types = ctx.principal.types;
    if (types && !types.includes("*") && !types.includes("task")) return { items: [], total: 0 };
    const extraItems = [
      ...(input.status !== undefined ? [{ op: "eq" as const, field: "status", value: input.status }] : []),
      ...(input.priority !== undefined ? [{ op: "eq" as const, field: "priority", value: input.priority }] : []),
      ...(input.assignee !== undefined ? [{ op: "eq" as const, field: "assignee", value: input.assignee }] : []),
      ...(input.identifier !== undefined ? [{ op: "eq" as const, field: "identifier", value: input.identifier }] : []),
    ];
    const extraFilter = extraItems.length ? { op: "and" as const, items: extraItems } : undefined;
    const baseQuery = buildNodeListQuery("task", raw, extraFilter);
    const rels = [
      ...(baseQuery.relations ?? []),
      ...(input.relatedTo && input.relationType
        ? [{ originId: input.relatedTo, key: input.relationType, direction: "in" as const }]
        : []),
    ];
    const nodeFields = [
      ...(input.tracker !== undefined
        ? [{ field: "tracker", value: input.tracker.trim(), ignoreCase: true as const }]
        : []),
      ...(input.externalKey !== undefined
        ? [{ field: "externalKey", value: input.externalKey.trim(), ignoreCase: false as const }]
        : []),
    ];
    const arrayContains = input.tag !== undefined ? [{ field: "tags", value: input.tag }] : [];
    const query = {
      ...baseQuery,
      ...(rels.length ? { relations: rels } : {}),
      ...(nodeFields.length ? { nodeFields } : {}),
      ...(arrayContains.length ? { arrayContains } : {}),
    };
    const result = await readNodePage<TaskEntity>(rt.backend, access, query);
    rt.assertActive();
    return { items: result.items.map(projectTask), total: result.total };
  }
  const target = input.relatedTo;
  if (target === undefined) return filterTasks((await loadSnapshot<TaskEntity>(rt, ctx, "task", true)).snapshot, input);
  const { snapshot } = await loadSnapshot<TaskEntity>(rt, ctx, "task", { edgeEndpointId: target });
  const ids = [...snapshot.edges.values()]
    .filter((e) => e.active && e.toId === target && e.relationType === input.relationType)
    .map((e) => `node:${e.fromId}`);
  return ids.length
    ? filterTasks((await loadByIds<TaskEntity>(rt, ctx, "task", ids)).snapshot, input)
    : { items: [], total: 0 };
}
