import { record } from "@madarch/contract-ui";
import type { CatalogRelation } from "./presentation.ts";

export interface FieldEntry {
  readonly name: string;
  readonly label: string;
  readonly kind: string;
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

function relationLines(
  entity: string,
  prefix: string,
  schema: Record<string, unknown>,
  relations: readonly CatalogRelation[],
): readonly string[] {
  const endpoints = record(record(schema.relations)?.endpoints) ?? {};
  const labels = new Map(relations.map((rel) => [rel.id, rel.label]));
  const ids = new Set([...Object.keys(endpoints), ...labels.keys()]);
  const lines: string[] = [];
  const dependencies = record(schema.dag)?.dependencies;
  if (Array.isArray(dependencies)) {
    for (const entry of dependencies) {
      const dep = record(entry);
      const id = dep?.relationType;
      if (!dep || typeof id !== "string") continue;
      ids.delete(id);
      const style = dep.requiredForFillOnly ? "o|..o{" : "||--o{";
      for (const target of kindsOf(dep.targets))
        lines.push(`  ${identifier(target, "related")} ${style} ${entity} : "${quote(labels.get(id) ?? id)}"`);
    }
  }
  for (const id of ids) {
    const target = relationTarget(prefix, endpoints[id]);
    if (!target) continue;
    const label = labels.get(id) ?? id;
    lines.push(`  ${entity} o|..o{ ${identifier(target, "related")} : "${quote(label)}"`);
  }
  return lines;
}

export interface DiagramInput {
  readonly prefix: string;
  readonly schema: Record<string, unknown>;
  readonly fields: readonly FieldEntry[];
  readonly relations: readonly CatalogRelation[];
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
