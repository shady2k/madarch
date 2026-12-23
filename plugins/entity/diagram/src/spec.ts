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
  reqEnum,
  reqString,
  type JsonRecord,
} from "./validators.ts";
const DIAGRAM_FORMATS = ["mermaid", "likec4", "archify", "text"] as const;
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
  pluginId: "system.entity.diagram",
  entityType: "diagram",
  kind: "doc.diagram",
  title: t("title"),
  owner: "diagram",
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
    bodyFields: Object.freeze([{ field: "content", format: "mermaid" }]),
    acceptsBlocks: true,
  }),
  rules: Object.freeze({ noSelfRelations: true, requireExistingEndpoints: true, softRetractRelations: true }),
});
export const listDiagramsSchema: OperationSchema = {
  parse(input: unknown): DiagramListInput {
    const obj = input === undefined ? {} : asRecord(input, "input");
    assertAllowedKeys(obj, ["format", "tag", "limit", "offset"], "input");
    const format = optEnum(obj, "format", DIAGRAM_FORMATS);
    const tag = optString(obj, "tag");
    return {
      ...(format !== undefined ? { format } : {}),
      ...(tag !== undefined ? { tag } : {}),
      limit: optInt(obj, "limit", 100, 1, 500),
      offset: optInt(obj, "offset", 0, 0, 100000),
    };
  },
};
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
function matchesDiagram(diagram: DiagramEntity, input: DiagramListInput): boolean {
  if (input.format !== undefined && diagram.format !== input.format) return false;
  return input.tag === undefined || diagram.tags.includes(input.tag);
}
export function filterDiagrams(snapshot: EntitySnapshot<DiagramEntity>, input: DiagramListInput) {
  const matched = [...snapshot.entities.values()]
    .filter((d) => matchesDiagram(d, input))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(input.offset, input.offset + input.limit), total: matched.length };
}
function diagramSearchText(d: DiagramEntity): string {
  return [d.id, d.title, d.summary ?? "", d.body ?? "", ...d.tags, d.format, d.description, d.content].join("\n");
}
export function searchDiagrams(snapshot: EntitySnapshot<DiagramEntity>, query: string, limit: number) {
  const needle = query.trim().toLowerCase();
  const matched = [...snapshot.entities.values()]
    .filter((d) => diagramSearchText(d).toLowerCase().includes(needle))
    .sort((a, b) => a.id.localeCompare(b.id));
  return { items: matched.slice(0, limit), total: matched.length };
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
