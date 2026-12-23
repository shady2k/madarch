import { t } from "./messages.ts";
import { countActiveRelations } from "@madarch/entity-runtime";
import type { OperationSchema } from "@madarch/contract-operations";
import { makeMeta, patchMeta, stripProv } from "./meta.ts";
import { RELATION_RULES, RELATION_TYPES, initCounts, type EntityBase, type EntitySnapshot } from "./store.ts";
import {
  asRecord,
  assertAllowedKeys,
  checkEntityId,
  optEnum,
  optInt,
  optString,
  optStringArray,
  reqEnum,
  type JsonRecord,
} from "./validators.ts";
export const COMPONENT_ID_PREFIX = "cmp-";
const COMPONENT_KINDS = ["kernel", "contract", "plugin", "app", "service", "tool"] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];
const COMPONENT_STATUSES = ["planned", "active", "deprecated"] as const;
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
  pluginId: "system.entity.component",
  entityType: "component",
  kind: "c4.component",
  title: t("title"),
  owner: "component",
  prefix: "component",
  fields: [...FIELDS, "name"],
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
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});
export const listComponentsSchema: OperationSchema = {
  parse(input: unknown): ComponentListInput {
    const obj = input === undefined ? {} : asRecord(input, "input");
    assertAllowedKeys(obj, ["componentKind", "status", "tag", "limit", "offset"], "input");
    const componentKind = optEnum(obj, "componentKind", COMPONENT_KINDS);
    const status = optEnum(obj, "status", COMPONENT_STATUSES);
    const tag = optString(obj, "tag");
    return {
      ...(componentKind !== undefined ? { componentKind } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(tag !== undefined ? { tag } : {}),
      limit: optInt(obj, "limit", 100, 1, 500),
      offset: optInt(obj, "offset", 0, 0, 100000),
    };
  },
};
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
function matchesComponent(c: ComponentEntity, input: ComponentListInput): boolean {
  if (input.componentKind !== undefined && c.componentKind !== input.componentKind) return false;
  if (input.status !== undefined && c.status !== input.status) return false;
  return input.tag === undefined || c.tags.includes(input.tag);
}
export function filterComponents(snapshot: EntitySnapshot<ComponentEntity>, input: ComponentListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((c) => matchesComponent(c, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(input.offset, input.offset + input.limit), total: matched.length };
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
  return { items: matched.slice(0, limit), total: matched.length };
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
