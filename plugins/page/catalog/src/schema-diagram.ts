import { localization } from "@madarch/contract-i18n";
import { record } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogRelation } from "./presentation.ts";

export interface FieldEntry {
  readonly name: string;
  readonly label: string;
  readonly kind: string;
  readonly rules?: readonly string[];
  readonly purpose?: string;
}

const HEADER = "erDiagram";

function identifier(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "_");
  if (!cleaned) return `_${fallback}`;
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `_${cleaned}`;
}

function quote(raw: string): string {
  return raw.replace(/["\r\n]+/g, "'");
}

function fieldTypes(schema: Record<string, unknown>): ReadonlyMap<string, string> {
  const rules = record(schema.fieldRules) ?? {};
  return new Map(
    Object.entries(rules).map(([name, value]) => {
      const entry = Object.entries(record(value) ?? {}).find(([key]) => key === "type");
      return [name, typeof entry?.[1] === "string" ? entry[1] : "text"];
    }),
  );
}

function kindName(kind: string): string {
  const parts = kind.split(".");
  return parts[parts.length - 1] || kind;
}

function kindsOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function relationTarget(prefix: string, pair: unknown): string | undefined {
  if (!Array.isArray(pair)) return undefined;
  const from = kindsOf(pair[0]).map(kindName);
  const to = kindsOf(pair[1]);
  if (from.includes(prefix)) return to[0];
  const backwards = kindsOf(pair[0]);
  return to.map(kindName).includes(prefix) ? backwards[0] : undefined;
}

function relationTargets(
  prefix: string,
  schema: Record<string, unknown>,
  relations: readonly CatalogRelation[],
): readonly { readonly id: string; readonly target: string; readonly label: string }[] {
  const endpoints = record(record(schema.relations)?.endpoints) ?? {};
  const labels = new Map(relations.map((rel) => [rel.id, rel.label]));
  const ids = new Set([...Object.keys(endpoints), ...labels.keys()]);
  const out: { id: string; target: string; label: string }[] = [];
  for (const id of ids) {
    const target = relationTarget(prefix, endpoints[id]);
    if (!target) continue;
    out.push({ id, target, label: labels.get(id) ?? id });
  }
  return out;
}

function relationLabel(labels: ReadonlyMap<string, string>, id: string): string {
  return quote(labels.get(id) ?? id);
}

function dagRelationLines(
  entity: string,
  schema: Record<string, unknown>,
  labels: ReadonlyMap<string, string>,
  included: Set<string>,
): string[] {
  const dependencies = record(schema.dag)?.dependencies;
  if (!Array.isArray(dependencies)) return [];
  const lines: string[] = [];
  for (const entry of dependencies) {
    const dependency = record(entry);
    if (!dependency || typeof dependency.relationType !== "string") continue;
    const id = dependency.relationType;
    included.add(id);
    const style = dependency.requiredForFillOnly ? "o|..o{" : "||--o{";
    for (const target of kindsOf(dependency.targets)) {
      lines.push(`  ${identifier(target, "related")} ${style} ${entity} : "${relationLabel(labels, id)}"`);
    }
  }
  return lines;
}

function relationLines(
  entity: string,
  prefix: string,
  schema: Record<string, unknown>,
  relations: readonly CatalogRelation[],
): readonly string[] {
  const included = new Set<string>();
  const labels = new Map(relations.map((relation) => [relation.id, relation.label]));
  const dagLines = dagRelationLines(entity, schema, labels, included);
  const otherLines = relationTargets(prefix, schema, relations)
    .filter((link) => !included.has(link.id))
    .map((link) => `  ${entity} o|..o{ ${identifier(link.target, "related")} : "${quote(link.label)}"`);
  return [...dagLines, ...otherLines];
}

export interface DiagramInput {
  readonly prefix: string;
  readonly schema: Record<string, unknown>;
  readonly fields: readonly FieldEntry[];
  readonly relations: readonly CatalogRelation[];
}

export interface DiagramEngineSource {
  readonly id: "likec4" | "mermaid" | "archify";
  readonly label: string;
  readonly format: "likec4" | "mermaid" | "archify";
  readonly source: string;
  readonly notice?: string;
}

function buildLikeC4Schema(input: DiagramInput): string {
  const entity = identifier(input.prefix, "entity");
  const links = relationTargets(input.prefix, input.schema, input.relations);
  const targets = [...new Set(links.map((link) => identifier(link.target, "related")))];
  const model = [
    `  ${entity} = entity "${quote(input.prefix)}"`,
    ...targets.filter((t) => t !== entity).map((t) => `  ${t} = entity "${quote(t)}"`),
    ...links
      .filter((link) => identifier(link.target, "related") !== entity)
      .map((link) => `  ${entity} -> ${identifier(link.target, "related")} "${quote(link.label)}"`),
  ];
  return [
    "specification {",
    "  element entity",
    "}",
    "",
    "model {",
    ...model,
    "}",
    "",
    "views {",
    "  view index {",
    `    title "${quote(input.prefix)}"`,
    "    include *",
    "  }",
    "}",
  ].join("\n");
}

function archifyRelationship(entity: string, link: { readonly target: string; readonly label: string }) {
  return {
    from: entity,
    to: identifier(link.target, "related"),
    label: link.label,
    fromCardinality: "many",
    toCardinality: "many",
    fromOptional: true,
    toOptional: true,
  };
}

function isSelfRelation(prefix: string, entity: string, target: string): boolean {
  return kindName(target) === prefix || identifier(target, "related") === entity;
}

function selfRelationNotice(
  entity: string,
  selfLinks: readonly { readonly target: string; readonly label: string }[],
): string | undefined {
  if (selfLinks.length === 0) return undefined;
  return t("archify-self-relations-notice", {
    relations: selfLinks
      .map((link) => `${entity} → ${identifier(kindName(link.target), "related")}: ${link.label}`)
      .join(", "),
  });
}

function archifyErdEntities(
  input: DiagramInput,
  entity: string,
  related: readonly string[],
): readonly Record<string, unknown>[] {
  const types = fieldTypes(input.schema);
  return [
    {
      id: entity,
      label: input.prefix,
      row: 0,
      col: 0,
      attributes: input.fields.map((field) => ({
        name: field.name,
        type: types.get(field.name) ?? "text",
      })),
    },
    ...related.map((id, index) => ({ id, label: id, row: index, col: 1, attributes: [] })),
  ];
}

function archifyErdEngine(input: DiagramInput): DiagramEngineSource {
  const entity = identifier(input.prefix, "entity");
  const allLinks = relationTargets(input.prefix, input.schema, input.relations);
  const selfLinks = allLinks.filter((link) => isSelfRelation(input.prefix, entity, link.target));
  const links = allLinks.filter((link) => !isSelfRelation(input.prefix, entity, link.target));
  const related = [...new Set(links.map((link) => identifier(link.target, "related")))];
  const source = JSON.stringify(
    {
      schema_version: 1,
      diagram_type: "erd",
      meta: { title: input.prefix, locale: localization()?.language() ?? "en", output: "diagram.html" },
      layout: { mode: "grid" },
      entities: archifyErdEntities(input, entity, related),
      relationships: links.map((link) => archifyRelationship(entity, link)),
    },
    null,
    2,
  );
  const notice = selfRelationNotice(entity, selfLinks);
  return { id: "archify", label: "Archify", format: "archify", source, ...(notice ? { notice } : {}) };
}

export function buildSchemaDiagram(input: DiagramInput): string {
  const entity = identifier(input.prefix, "entity");
  const types = fieldTypes(input.schema);
  const lines = [HEADER, `  ${entity} {`];
  for (const field of input.fields) {
    const type = identifier(types.get(field.name) ?? "text", "text");
    lines.push(`    ${type} ${identifier(field.name, "field")} "${quote(field.label)}"`);
  }
  lines.push("  }", ...relationLines(entity, input.prefix, input.schema, input.relations));
  return lines.join("\n");
}

export function buildSchemaDiagramEngines(input: DiagramInput): readonly DiagramEngineSource[] {
  return [
    { id: "likec4", label: "LikeC4", format: "likec4", source: buildLikeC4Schema(input) },
    { id: "mermaid", label: "Mermaid", format: "mermaid", source: buildSchemaDiagram(input) },
    archifyErdEngine(input),
  ];
}
