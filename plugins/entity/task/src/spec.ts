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
  dag: { root: false, dependencies: [] } as const,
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
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          title: "Start with an action verb and name the deliverable outcome.",
          summary: "State the slice scope, target surface, and what is intentionally out of scope.",
          body: "List acceptance checks and constraints. Pass required causeId separately on create (requirement, feature, defect, incident, technical-debt, or research), not only in body.",
          status: "Keep status aligned with the real workflow stage rather than leaving finished work open.",
        },
        avoid: [
          "Do not replace requirements or architectural decisions with a task — link to requirement or adr.",
          "Do not bundle unrelated deliverables into one mega-task.",
          "Do not describe a task as a vague activity like 'investigate' without a concrete deliverable.",
        ],
        example:
          "Good: Add Retry-After to POST /v1/orders (causeId: existing requirement ID); check: 429 returns Retry-After and passes unit test. Bad: Work on API (no causeId).",
      },
      ru: {
        hints: {
          title: "Начинайте с глагола действия и называйте конкретный результат.",
          summary: "Укажите границы среза, затронутую область и то, что сознательно не входит в задачу.",
          body: "Перечислите критерии приёмки и ограничения. Обязательный causeId передавайте отдельным полем при создании (requirement, feature, defect, incident, technical-debt или research), а не только ссылкой в body.",
          status: "Держите статус в соответствии с реальным этапом работы.",
        },
        avoid: [
          "Не подменяйте задачей требование или архитектурное решение — связывайте с requirement или adr.",
          "Не объединяйте несвязанные изменения в одну большую задачу.",
          "Не формулируйте задачу размытым процессом вроде «посмотреть API» без проверяемого итога.",
        ],
        example:
          "Хорошо: Добавить Retry-After в POST /v1/orders (causeId: ID существующего требования); проверка: 429 возвращает Retry-After, тест зелёный. Плохо: Поработать над API (без causeId).",
      },
    },
  } as const,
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
  grounding: Object.freeze({
    blocks: Object.freeze([
      Object.freeze({ field: "summary", kind: "field" as const }),
      Object.freeze({ field: "body", kind: "field" as const }),
    ]),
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
export type TaskListFields = Partial<TaskListInput> & { readonly partOf?: string; readonly milestone?: string };

export function normalizeTaskList(raw: TaskListFields): TaskListInput {
  const input = withPage(raw);
  return { ...input, ...parseRelationFilter({ ...input }) };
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
