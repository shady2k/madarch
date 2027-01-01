import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { t } from "./messages.ts";
import { countActiveRelations, readView } from "@madarch/entity-runtime";
import { makeMeta, patchMeta, stripProv } from "./meta.ts";
import { RELATION_RULES, RELATION_TYPES, initCounts, type EntityBase, type EntitySnapshot } from "./store.ts";
import {
  assertAllowedKeys,
  checkEntityId,
  optEnum,
  optString,
  reqEnum,
  reqString,
  type JsonRecord,
} from "./validators.ts";
export const DIAGRAM_FORMATS = ["mermaid", "likec4", "archify", "text"] as const;
export type DiagramFormat = (typeof DIAGRAM_FORMATS)[number];
export interface DiagramEntity extends EntityBase {
  readonly entityType: "diagram";
  readonly format: DiagramFormat;
  readonly content: string;
  readonly description: string;
}
export interface DiagramListInput {
  readonly format?: DiagramFormat;
  readonly tag?: string;
  readonly limit: number;
  readonly offset: number;
}
const FIELDS = ["title", "summary", "body", "tags", "format", "content", "description"] as const;
export const DIAGRAM_TYPE_RULE = Object.freeze({
  dag: { root: true, dependencies: [] } as const,
  pluginId: "system.entity.diagram",
  entityType: "diagram",
  kind: "doc.diagram",
  title: t("title"),
  owner: "diagram",
  sources: [internalEntityCatalogSource] as const,
  prefix: "diagram",
  createIdPrefix: "dgm-",
  sourceField: "content",
  formatField: "format",
  fields: FIELDS,
  formats: DIAGRAM_FORMATS,
  relationTypes: RELATION_TYPES,
  relations: RELATION_RULES,
  presentation: Object.freeze({
    version: "1.0.0" as const,
    bodyFields: Object.freeze([{ field: "content", format: "mermaid", formatField: "format" }]),
    acceptsBlocks: true,
  }),
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});
export function createDiagram(
  data: JsonRecord,
  explicitId: string | undefined,
  actor: string,
  now: string,
): DiagramEntity {
  assertAllowedKeys(stripProv(data), [...FIELDS, "id", "requestId"], "diagram");
  const id = checkEntityId(explicitId ?? `dgm-${crypto.randomUUID().slice(0, 8)}`);
  const meta = makeMeta(id, "diagram", data, actor, now);
  return Object.freeze({
    ...meta,
    entityType: "diagram" as const,
    format: reqEnum(data, "format", DIAGRAM_FORMATS),
    content: reqString(data, "content"),
    description: optString(data, "description", true) ?? "",
  });
}
export function patchDiagram(existing: DiagramEntity, patch: JsonRecord, actor: string, now: string): DiagramEntity {
  assertAllowedKeys(stripProv(patch), FIELDS, "diagram");
  const meta = patchMeta(existing, patch, actor, now);
  return Object.freeze({
    ...meta,
    entityType: "diagram" as const,
    format: optEnum(patch, "format", DIAGRAM_FORMATS) ?? existing.format,
    content: optString(patch, "content") ?? existing.content,
    description: optString(patch, "description", true) ?? existing.description,
  });
}
export function matchesDiagram(diagram: DiagramEntity, input: DiagramListInput): boolean {
  if (input.format !== undefined && diagram.format !== input.format) return false;
  return input.tag === undefined || diagram.tags.includes(input.tag);
}
const DIAGRAM_VIEW = { summaryField: "summary" } as const;
export function projectDiagram(d: DiagramEntity) {
  return readView(DIAGRAM_VIEW, { ...d });
}
export function filterDiagrams(snapshot: EntitySnapshot<DiagramEntity>, input: DiagramListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((d) => matchesDiagram(d, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(input.offset, input.offset + input.limit).map(projectDiagram), total: matched.length };
}
function diagramSearchText(d: DiagramEntity): string {
  return [d.id, d.title, d.summary ?? "", d.body ?? "", ...d.tags, d.format, d.description, d.content].join("\n");
}
export function searchDiagrams(snapshot: EntitySnapshot<DiagramEntity>, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matched = [...snapshot.entities.values()]
    .filter((d) => diagramSearchText(d).toLowerCase().includes(needle))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(0, limit).map(projectDiagram), total: matched.length };
}
export function buildDiagramSummary(snapshot: EntitySnapshot<DiagramEntity>) {
  const byFormat = initCounts(DIAGRAM_FORMATS);
  for (const diagram of snapshot.entities.values()) byFormat[diagram.format] += 1;
  return {
    entityType: "diagram",
    total: snapshot.entities.size,
    byFormat,
    activeRelationsByType: countActiveRelations(snapshot, RELATION_TYPES),
  };
}
