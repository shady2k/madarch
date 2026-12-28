import { t } from "./messages.ts";
import { withPage } from "@madarch/entity-runtime";
import { resolveExternalKey } from "./external-key.ts";
import { makeMeta, patchMeta, stripProv } from "./meta.ts";
import { RELATION_RULES, RELATION_TYPES, type EntityBase } from "./store.ts";
import { assertAllowedKeys, checkEntityId, optEnum, optString, type JsonRecord } from "./validators.ts";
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
  readonly identifier?: string;
}
export interface TaskListInput {
  readonly status?: TaskStatus;
  readonly priority?: TaskPriority;
  readonly assignee?: string;
  readonly tracker?: string;
  readonly externalKey?: string;
  readonly identifier?: string;
  readonly tag?: string;
  readonly relatedTo?: string;
  readonly relationType?: (typeof RELATION_RULES.out)[number];
  readonly limit: number;
  readonly offset: number;
}
const FIELDS = [
  "identifier",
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
  dag: { root: true, dependencies: [] } as const,
  pluginId: "system.entity.task",
  entityType: "task",
  kind: "work.task",
  title: t("title"),
  owner: "task",
  prefix: "task",
  sources: ["scrum.guide.2020", "atlassian.jira-work-item"] as const,
  idField: "id",
  createIdPrefix: "TASK",
  idPrefix: "TASK",
  fields: FIELDS,
  uniqueKeys: UNIQUE_KEYS,
  statuses: TASK_STATUSES,
  priorities: TASK_PRIORITIES,
  relationTypes: RELATION_TYPES,
  listRelationFilter: { target: "relatedTo", alias: "partOf", defaultRelationType: "partOf", direction: "out" },
  relations: RELATION_RULES,
  presentation: Object.freeze({
    version: "1.0.0" as const,
    bodyFields: Object.freeze([
      Object.freeze({ field: "summary", format: "markdown" }),
      Object.freeze({ field: "body", format: "markdown" }),
    ]),
    acceptsBlocks: true,
  }),
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});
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
export function normalizeTaskList(raw: unknown): TaskListInput {
  const input = withPage(raw as Partial<TaskListInput> & JsonRecord);
  return { ...input, ...parseRelationFilter(input) };
}
const buildTask = (
  meta: EntityBase,
  status: TaskStatus,
  priority: TaskPriority,
  assignee: string | undefined,
  ext: ReturnType<typeof resolveExternalKey>,
  identifier?: string,
): TaskEntity =>
  Object.freeze({
    ...meta,
    entityType: "task" as const,
    status,
    priority,
    ...(assignee !== undefined ? { assignee } : {}),
    ...(identifier !== undefined ? { identifier } : {}),
    ...ext,
  });
export const TASK_CAUSE_TYPES = ["requirement", "feature", "defect", "incident", "technical-debt", "research"] as const;

export function createTask(data: JsonRecord, explicitId: string | undefined, actor: string, now: string): TaskEntity {
  assertAllowedKeys(stripProv(data), [...FIELDS, "id", "requestId"], "task");
  const id = checkEntityId(explicitId ?? `tsk-${crypto.randomUUID()}`);
  const ext = resolveExternalKey(optString(data, "tracker"), optString(data, "externalKey"));
  return buildTask(
    makeMeta(id, "task", data, actor, now),
    optEnum(data, "status", TASK_STATUSES) ?? "todo",
    optEnum(data, "priority", TASK_PRIORITIES) ?? "medium",
    optString(data, "assignee"),
    ext,
    optString(data, "identifier"),
  );
}
export function patchTask(existing: TaskEntity, patch: JsonRecord, actor: string, now: string): TaskEntity {
  assertAllowedKeys(stripProv(patch), FIELDS, "task");
  const ext = resolveExternalKey(
    optString(patch, "tracker") ?? existing.tracker,
    optString(patch, "externalKey") ?? existing.externalKey,
  );
  return buildTask(
    patchMeta(existing, patch, actor, now),
    optEnum(patch, "status", TASK_STATUSES) ?? existing.status,
    optEnum(patch, "priority", TASK_PRIORITIES) ?? existing.priority,
    optString(patch, "assignee") ?? existing.assignee,
    ext,
    optString(patch, "identifier") ?? existing.identifier,
  );
}
