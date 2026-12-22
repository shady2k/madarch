import type { OperationContext } from "@madarch/contract-operations";
import { countActiveRelations } from "@madarch/entity-runtime";
import {
  RELATION_TYPES,
  initCounts,
  loadByIds,
  loadSnapshot,
  type EntityRuntime,
  type EntitySnapshot,
} from "./store.ts";
import type { TaskEntity, TaskListInput, TaskPriority, TaskStatus } from "./spec.ts";
function matchesRef(task: TaskEntity, input: TaskListInput): boolean {
  const trackerOk =
    input.tracker === undefined || task.tracker?.trim().toLowerCase() === input.tracker.trim().toLowerCase();
  const keyOk = input.externalKey === undefined || task.externalKey?.trim() === input.externalKey.trim();
  return trackerOk && keyOk;
}
function matchesMeta(task: TaskEntity, input: TaskListInput): boolean {
  const statusOk = input.status === undefined || task.status === input.status;
  const priorityOk = input.priority === undefined || task.priority === input.priority;
  const assigneeOk = input.assignee === undefined || task.assignee === input.assignee;
  return statusOk && priorityOk && assigneeOk;
}
function matchesTask(task: TaskEntity, input: TaskListInput): boolean {
  return (
    matchesMeta(task, input) && matchesRef(task, input) && (input.tag === undefined || task.tags.includes(input.tag))
  );
}
function filterTasks(snapshot: EntitySnapshot<TaskEntity>, input: TaskListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((task) => matchesTask(task, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(input.offset, input.offset + input.limit), total: matched.length };
}
function taskSearchText(t: TaskEntity): string {
  const base = [t.id, t.title, t.summary ?? "", t.body ?? "", ...t.tags];
  return [...base, t.status, t.priority, t.assignee ?? "", t.tracker ?? "", t.externalKey ?? ""].join("\n");
}
export function searchTasks(snapshot: EntitySnapshot<TaskEntity>, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matched = [...snapshot.entities.values()]
    .filter((t) => taskSearchText(t).toLowerCase().includes(needle))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(0, limit), total: matched.length };
}
export function buildTaskSummary(
  snapshot: EntitySnapshot<TaskEntity>,
  statuses: readonly TaskStatus[],
  priorities: readonly TaskPriority[],
) {
  const byStatus = initCounts(statuses);
  const byPriority = initCounts(priorities);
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
  const target = input.relatedTo;
  if (target === undefined) {
    const { snapshot } = await loadSnapshot<TaskEntity>(rt, ctx, "task", true);
    return filterTasks(snapshot, input);
  }
  const { snapshot } = await loadSnapshot<TaskEntity>(rt, ctx, "task", { edgeEndpointId: target });
  const ids = [...snapshot.edges.values()]
    .filter((edge) => edge.active && edge.toId === target && edge.relationType === input.relationType)
    .map((edge) => `node:${edge.fromId}`);
  if (!ids.length) return { items: [], total: 0 };
  return filterTasks((await loadByIds<TaskEntity>(rt, ctx, "task", ids)).snapshot, input);
}
