import { t } from "./messages.ts";
import { countActiveRelations, readView } from "@madarch/entity-runtime";
import { makeMeta, patchMeta, stripProv } from "./meta.ts";
import { RELATION_RULES, RELATION_TYPES, initCounts, type EntityBase, type EntitySnapshot } from "./store.ts";
import {
  assertAllowedKeys,
  checkEntityId,
  optEnum,
  optString,
  optStringArray,
  reqEnum,
  type JsonRecord,
} from "./validators.ts";
export const COMPONENT_ID_PREFIX = "cmp-";
export const COMPONENT_KINDS = ["kernel", "contract", "plugin", "app", "service", "tool"] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];
export const COMPONENT_STATUSES = ["planned", "active", "deprecated"] as const;
export type ComponentStatus = (typeof COMPONENT_STATUSES)[number];
export interface ComponentEntity extends EntityBase {
  readonly entityType: "component";
  readonly name?: string;
  readonly componentKind: ComponentKind;
  readonly status: ComponentStatus;
  readonly description: string;
  readonly contracts?: readonly string[];
}
export interface ComponentListInput {
  readonly componentKind?: ComponentKind;
  readonly status?: ComponentStatus;
  readonly tag?: string;
  readonly limit: number;
  readonly offset: number;
}
const FIELDS = ["title", "summary", "body", "tags", "componentKind", "status", "description", "contracts"] as const;
export const COMPONENT_SERVICE_KEY = {
  role: "container",
  relationType: "container.contains-component",
  side: "to",
  target: "service",
} as const;
export const COMPONENT_TYPE_RULE = Object.freeze({
  dag: {
    root: false,
    dependencies: [
      {
        relationType: COMPONENT_SERVICE_KEY.relationType,
        role: COMPONENT_SERVICE_KEY.role,
        targets: [COMPONENT_SERVICE_KEY.target],
        requiredForFillOnly: false,
      },
    ],
  } as const,
  pluginId: "system.entity.component",
  entityType: "component",
  kind: "c4.component",
  title: t("title"),
  owner: "component",
  prefix: "component",
  fields: [...FIELDS, "name"] as const,
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name a coherent technical building block within its container.",
          description: "Say what the component owns, which interfaces it exposes, and which dependencies it needs.",
          contracts: "List the contracts that callers actually use.",
        },
        avoid: ["Do not model every file or class as a component.", "Do not substitute a path for the responsibility."],
        example:
          "My Meetings API: the Meetings module owns meeting scheduling and attendance; callers send commands and queries through its module interface.",
      },
      ru: {
        hints: {
          name: "Назовите часть контейнера с одной связной технической ответственностью.",
          description: "Укажите ответственность компонента, его интерфейсы и необходимые зависимости.",
          contracts: "Перечислите контракты, которыми действительно пользуются вызывающие компоненты.",
        },
        avoid: [
          "Не моделируйте каждый файл или класс как компонент.",
          "Не подменяйте ответственность путём в репозитории.",
        ],
        example:
          "My Meetings API: модуль Meetings отвечает за планирование встреч и участие в них; вызывающий код передаёт команды и запросы через интерфейс модуля.",
      },
    },
  } as const,
  sources: ["c4.abstractions"] as const,
  catalogId: "c4.component",
  key: ["name"],
  keyEdge: COMPONENT_SERVICE_KEY,
  content: { field: "body", format: "markdown" },
  navigation: { label: t("label"), collection: "component" },
  componentKinds: COMPONENT_KINDS,
  statuses: COMPONENT_STATUSES,
  relationTypes: RELATION_TYPES,
  relations: RELATION_RULES,
  presentation: Object.freeze({
    version: "1.0.0" as const,
    bodyFields: Object.freeze([{ field: "body", format: "markdown" }]),
    acceptsBlocks: true,
  }),
  grounding: Object.freeze({
    blocks: Object.freeze([
      Object.freeze({ field: "body", kind: "field" as const }),
    ]),
  }),
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});
export function createComponent(
  data: JsonRecord,
  explicitId: string | undefined,
  actor: string,
  now: string,
): ComponentEntity {
  assertAllowedKeys(stripProv(data), [...FIELDS, "id", "requestId", "name", "ownerId"], "component");
  const id = checkEntityId(explicitId ?? `${COMPONENT_ID_PREFIX}${crypto.randomUUID().slice(0, 8)}`);
  const meta = makeMeta(id, "component", data, actor, now);
  const contracts = optStringArray(data, "contracts");
  return Object.freeze({
    ...meta,
    entityType: "component" as const,
    name: optString(data, "name") ?? meta.title,
    componentKind: reqEnum(data, "componentKind", COMPONENT_KINDS),
    status: optEnum(data, "status", COMPONENT_STATUSES) ?? "active",
    description: optString(data, "description", true) ?? "",
    ...(contracts !== undefined ? { contracts } : {}),
  });
}
export function patchComponent(
  existing: ComponentEntity,
  patch: JsonRecord,
  actor: string,
  now: string,
): ComponentEntity {
  assertAllowedKeys(stripProv(patch), FIELDS, "component");
  const meta = patchMeta(existing, patch, actor, now);
  const contracts = optStringArray(patch, "contracts") ?? existing.contracts;
  return Object.freeze({
    ...meta,
    entityType: "component" as const,
    ...(existing.name === undefined ? {} : { name: existing.name }),
    componentKind: optEnum(patch, "componentKind", COMPONENT_KINDS) ?? existing.componentKind,
    status: optEnum(patch, "status", COMPONENT_STATUSES) ?? existing.status,
    description: optString(patch, "description", true) ?? existing.description,
    ...(contracts !== undefined ? { contracts } : {}),
  });
}
export function matchesComponent(c: ComponentEntity, input: ComponentListInput): boolean {
  if (input.componentKind !== undefined && c.componentKind !== input.componentKind) return false;
  if (input.status !== undefined && c.status !== input.status) return false;
  return input.tag === undefined || c.tags.includes(input.tag);
}
const COMPONENT_VIEW = { summaryField: "summary" } as const;
export function projectComponent(c: ComponentEntity) {
  return readView(COMPONENT_VIEW, c);
}
export function filterComponents(snapshot: EntitySnapshot<ComponentEntity>, input: ComponentListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((c) => matchesComponent(c, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return {
    items: matched.slice(input.offset, input.offset + input.limit).map(projectComponent),
    total: matched.length,
  };
}
function componentSearchText(c: ComponentEntity): string {
  return [
    c.id,
    c.title,
    c.summary ?? "",
    c.body ?? "",
    ...c.tags,
    c.componentKind,
    c.status,
    c.description,
    ...(c.contracts ?? []),
  ].join("\n");
}
export function searchComponents(snapshot: EntitySnapshot<ComponentEntity>, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matched = [...snapshot.entities.values()]
    .filter((c) => componentSearchText(c).toLowerCase().includes(needle))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(0, limit).map(projectComponent), total: matched.length };
}
export function buildComponentSummary(snapshot: EntitySnapshot<ComponentEntity>) {
  const byKind = initCounts(COMPONENT_KINDS);
  const byStatus = initCounts(COMPONENT_STATUSES);
  for (const c of snapshot.entities.values()) {
    byKind[c.componentKind] += 1;
    byStatus[c.status] += 1;
  }
  return {
    entityType: "component",
    total: snapshot.entities.size,
    byKind,
    byStatus,
    activeRelationsByType: countActiveRelations(snapshot, RELATION_TYPES),
  };
}
