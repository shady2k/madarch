import { t } from "./messages.ts";
import type { OperationSchema } from "@madarch/contract-operations";
import { resolveExternalKey } from "./external-key.ts";
import { makeMeta, patchMeta, stripProv } from "./meta.ts";
import { RELATION_RULES, RELATION_TYPES, type EntityBase } from "./store.ts";
import {
  asRecord,
  assertAllowedKeys,
  checkEntityId,
  optEnum,
  optInt,
  optString,
  type JsonRecord,
} from "./validators.ts";
export const TASK_STATUSES = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "blocked",
  "cancelled",
  "deferred",
  "tombstone",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["low", "medium", "high", "critical"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export interface TaskEntity extends EntityBase {
  readonly entityType: "task";
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly assignee?: string;
  readonly tracker?: string;
  readonly externalKey?: string;
}
export interface TaskListInput {
  readonly status?: TaskStatus;
  readonly priority?: TaskPriority;
  readonly assignee?: string;
  readonly tracker?: string;
  readonly externalKey?: string;
  readonly tag?: string;
  readonly relatedTo?: string;
  readonly relationType?: (typeof RELATION_RULES.out)[number];
  readonly limit: number;
  readonly offset: number;
}
const FIELDS = [
  "title",
  "summary",
  "body",
  "tags",
  "status",
  "priority",
  "assignee",
  "tracker",
  "externalKey",
] as const;
const UNIQUE_KEYS = Object.freeze([
  Object.freeze({ fields: Object.freeze(["tracker", "externalKey"] as const), optional: true }),
]);
export const TASK_TYPE_RULE = Object.freeze({
  pluginId: "system.entity.task",
  entityType: "task",
  kind: "work.task",
  title: t("title"),
  owner: "task",
  prefix: "task",
  idField: "id",
  createIdPrefix: "tsk-",
  fields: FIELDS,
  uniqueKeys: UNIQUE_KEYS,
  statuses: TASK_STATUSES,
  priorities: TASK_PRIORITIES,
  relationTypes: RELATION_TYPES,
  listRelationFilter: { target: "relatedTo", alias: "partOf", defaultRelationType: "partOf", direction: "out" },
  relations: RELATION_RULES,
  presentation: Object.freeze({ version: "1.0.0" as const, bodyFields: Object.freeze([]), acceptsBlocks: true }),
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});
function pickStrings<const K extends string>(obj: JsonRecord, keys: readonly K[]): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const val = optString(obj, key);
    if (val !== undefined) out[key] = val;
  }
  return out;
}
function pickPartOf(obj: JsonRecord): string | undefined {
  const [partOf, milestone] = [optString(obj, "partOf"), optString(obj, "milestone")];
  if (partOf !== undefined && milestone !== undefined) throw new Error("milestone cannot be combined with partOf");
  return partOf ?? milestone;
}
function parseRelationFilter(obj: JsonRecord): Pick<TaskListInput, "relatedTo" | "relationType"> {
  const partOf = pickPartOf(obj);
  const relatedTo = optString(obj, "relatedTo");
  const relationType = optEnum(obj, "relationType", RELATION_RULES.out);
  if (partOf !== undefined) {
    if (relatedTo !== undefined || (relationType !== undefined && relationType !== "partOf"))
      throw new Error("partOf cannot be combined with relatedTo or a different relationType");
    return { relatedTo: checkEntityId(partOf), relationType: "partOf" };
  }
  if (relatedTo !== undefined) return { relatedTo: checkEntityId(relatedTo), relationType: relationType ?? "partOf" };
  if (relationType !== undefined) throw new Error("relationType requires relatedTo or partOf");
  return {};
}
export const listTasksSchema: OperationSchema = {
  parse(input: unknown): TaskListInput {
    const obj = input === undefined ? {} : asRecord(input, "input");
    assertAllowedKeys(
      obj,
      [
        "status",
        "priority",
        "assignee",
        "tracker",
        "externalKey",
        "tag",
        "relatedTo",
        "partOf",
        "milestone",
        "relationType",
        "limit",
        "offset",
      ],
      "input",
    );
    const status = optEnum(obj, "status", TASK_STATUSES);
    const priority = optEnum(obj, "priority", TASK_PRIORITIES);
    return {
      ...parseRelationFilter(obj),
      ...(status !== undefined ? { status } : {}),
      ...(priority !== undefined ? { priority } : {}),
      ...pickStrings(obj, ["assignee", "tracker", "externalKey", "tag"]),
      limit: optInt(obj, "limit", 100, 1, 500),
      offset: optInt(obj, "offset", 0, 0, 100000),
    };
  },
};
export function createTask(data: JsonRecord, explicitId: string | undefined, actor: string, now: string): TaskEntity {
  assertAllowedKeys(stripProv(data), [...FIELDS, "id", "requestId"], "task");
  const id = checkEntityId(explicitId ?? `tsk-${crypto.randomUUID()}`);
  const meta = makeMeta(id, "task", data, actor, now);
  const assignee = optString(data, "assignee");
  const ext = resolveExternalKey(optString(data, "tracker"), optString(data, "externalKey"));
  const status = optEnum(data, "status", TASK_STATUSES) ?? "todo";
  const priority = optEnum(data, "priority", TASK_PRIORITIES) ?? "medium";
  return Object.freeze({
    ...meta,
    entityType: "task" as const,
    status,
    priority,
    ...(assignee !== undefined ? { assignee } : {}),
    ...ext,
  });
}
export function patchTask(existing: TaskEntity, patch: JsonRecord, actor: string, now: string): TaskEntity {
  assertAllowedKeys(stripProv(patch), FIELDS, "task");
  const meta = patchMeta(existing, patch, actor, now);
  const assignee = optString(patch, "assignee") ?? existing.assignee;
  const ext = resolveExternalKey(
    optString(patch, "tracker") ?? existing.tracker,
    optString(patch, "externalKey") ?? existing.externalKey,
  );
  const status = optEnum(patch, "status", TASK_STATUSES) ?? existing.status;
  const priority = optEnum(patch, "priority", TASK_PRIORITIES) ?? existing.priority;
  return Object.freeze({
    ...meta,
    entityType: "task" as const,
    status,
    priority,
    ...(assignee !== undefined ? { assignee } : {}),
    ...ext,
  });
}
