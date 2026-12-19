import type { OperationSchema } from "@madarch/contract-operations";
import { makeMeta, patchMeta } from "./meta.ts";
import { countActiveRelations } from "./relations.ts";
import { RELATION_TYPES, initCounts, type EntityBase, type EntitySnapshot } from "./store.ts";
import {
  asRecord,
  assertAllowedKeys,
  checkEntityId,
  optEnum,
  optInt,
  optString,
  type JsonRecord,
} from "./validators.ts";

const TASK_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "blocked", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
const TASK_PRIORITIES = ["low", "medium", "high", "critical"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export interface TaskEntity extends EntityBase {
  readonly entityType: "task";
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly assignee?: string;
}

export interface TaskListInput {
  readonly status?: TaskStatus;
  readonly priority?: TaskPriority;
  readonly assignee?: string;
  readonly tag?: string;
  readonly limit: number;
  readonly offset: number;
}

const FIELDS = ["title", "summary", "body", "tags", "status", "priority", "assignee"] as const;

export const TASK_TYPE_RULE = Object.freeze({
  pluginId: "system.entity.task",
  entityType: "task",
  title: "Task",
  owner: "task",
  prefix: "task",
  fields: FIELDS,
  statuses: TASK_STATUSES,
  priorities: TASK_PRIORITIES,
  relationTypes: RELATION_TYPES,
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});

export const listTasksSchema: OperationSchema = {
  parse(input: unknown): TaskListInput {
    const obj = input === undefined ? {} : asRecord(input, "input");
    assertAllowedKeys(obj, ["status", "priority", "assignee", "tag", "limit", "offset"], "input");
    const status = optEnum(obj, "status", TASK_STATUSES);
    const priority = optEnum(obj, "priority", TASK_PRIORITIES);
    const assignee = optString(obj, "assignee");
    const tag = optString(obj, "tag");
    return {
      ...(status !== undefined ? { status } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...(assignee !== undefined ? { assignee } : {}),
      ...(tag !== undefined ? { tag } : {}),
      limit: optInt(obj, "limit", 100, 1, 500),
      offset: optInt(obj, "offset", 0, 0, 100000),
    };
  },
};

export function createTask(data: JsonRecord, explicitId: string | undefined, actor: string, now: string): TaskEntity {
  assertAllowedKeys(data, [...FIELDS, "id", "requestId"], "task");
  const id = checkEntityId(explicitId ?? `tsk-${crypto.randomUUID().slice(0, 8)}`);
  const meta = makeMeta(id, "task", data, actor, now);
  const assignee = optString(data, "assignee");
  return Object.freeze({
    ...meta,
    entityType: "task" as const,
    status: optEnum(data, "status", TASK_STATUSES) ?? "todo",
    priority: optEnum(data, "priority", TASK_PRIORITIES) ?? "medium",
    ...(assignee !== undefined ? { assignee } : {}),
  });
}

export function patchTask(existing: TaskEntity, patch: JsonRecord, actor: string, now: string): TaskEntity {
  assertAllowedKeys(patch, FIELDS, "task");
  const meta = patchMeta(existing, patch, actor, now);
  const assignee = optString(patch, "assignee") ?? existing.assignee;
  return Object.freeze({
    ...meta,
    entityType: "task" as const,
    status: optEnum(patch, "status", TASK_STATUSES) ?? existing.status,
    priority: optEnum(patch, "priority", TASK_PRIORITIES) ?? existing.priority,
    ...(assignee !== undefined ? { assignee } : {}),
  });
}

function matchesTask(task: TaskEntity, input: TaskListInput): boolean {
  if (input.status !== undefined && task.status !== input.status) return false;
  if (input.priority !== undefined && task.priority !== input.priority) return false;
  if (input.assignee !== undefined && task.assignee !== input.assignee) return false;
  return input.tag === undefined || task.tags.includes(input.tag);
}

export function filterTasks(snapshot: EntitySnapshot<TaskEntity>, input: TaskListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((task) => matchesTask(task, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(input.offset, input.offset + input.limit), total: matched.length };
}

function taskSearchText(t: TaskEntity): string {
  return [t.id, t.title, t.summary ?? "", t.body ?? "", ...t.tags, t.status, t.priority, t.assignee ?? ""].join("\n");
}

export function searchTasks(snapshot: EntitySnapshot<TaskEntity>, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matched = [...snapshot.entities.values()]
    .filter((t) => taskSearchText(t).toLowerCase().includes(needle))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(0, limit), total: matched.length };
}

export function buildTaskSummary(snapshot: EntitySnapshot<TaskEntity>) {
  const byStatus = initCounts(TASK_STATUSES);
  const byPriority = initCounts(TASK_PRIORITIES);
  for (const task of snapshot.entities.values()) {
    byStatus[task.status] += 1;
    byPriority[task.priority] += 1;
  }
  return {
    entityType: "task",
    total: snapshot.entities.size,
    byStatus,
    byPriority,
    activeRelationsByType: countActiveRelations(snapshot),
  };
}
