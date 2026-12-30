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

function attributeText(raw: string): string {
  return raw.replace(/[`\r\n]+/g, "’");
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

function readDirectedTarget(item: unknown, endpoint: "from" | "to") {
  const edge = record(item);
  const id = edge?.relation;
  const type = edge?.[endpoint];
  return typeof id === "string" && typeof type === "string" ? { id, type } : undefined;
}

function directedLabel(directed: Record<string, unknown>, side: "outgoing" | "inverse", id: string, edge: unknown) {
  const direction = side === "outgoing" ? "forward" : "inverse";
  const endpoints = record(edge);
  const label = record(directed.labels)?.[JSON.stringify([direction, id, endpoints?.from, endpoints?.to])];
  return typeof label === "string" ? label : undefined;
}

function normalizedTargets(schema: Record<string, unknown>) {
  const directed = record(schema.directedRelations);
  if (!directed) return undefined;
  const targets = new Map<string, { id: string; target: string; label: string }>();
  for (const [side, endpoint] of [
    ["outgoing", "to"],
    ["inverse", "from"],
  ] as const) {
    const edges: unknown = directed[side];
    if (!Array.isArray(edges)) continue;
    for (const item of edges as unknown[]) {
      const target = readDirectedTarget(item, endpoint);
      if (!target) continue;
      const { id, type } = target;
      const label =
        directedLabel(directed, side, id, item) ?? t(side === "outgoing" ? "relations-outgoing" : "relations-incoming");
      targets.set(JSON.stringify([side, id, type]), { id, target: type, label });
    }
  }
  return [...targets.values()];
}

function relationTargets(
  input: DiagramInput,
): readonly { readonly id: string; readonly target: string; readonly label: string }[] {
  const { prefix, schema, relations } = input;
  const endpoints = record(record(schema.relations)?.endpoints) ?? {};
  const labels = new Map(relations.map((rel) => [rel.id, rel.label]));
  const normalized = normalizedTargets(schema);
  if (normalized) return normalized.filter(({ target }) => targetLabel(input, target) !== undefined);
  const ids = new Set([...Object.keys(endpoints), ...labels.keys()]);
  const out: { id: string; target: string; label: string }[] = [];
  for (const id of ids) {
    const target = relationTarget(prefix, endpoints[id]);
    if (!target || targetLabel(input, target) === undefined) continue;
    out.push({ id, target, label: labels.get(id) ?? t("relations-outgoing") });
  }
  return out;
}

function relationLabel(labels: ReadonlyMap<string, string>, id: string): string {
  return quote(labels.get(id) ?? t("relations-incoming"));
}

function dagRelationLines(
  entity: string,
  input: DiagramInput,
  labels: ReadonlyMap<string, string>,
  included: Set<string>,
  targets: Map<string, string>,
): string[] {
  const dependencies = record(input.schema.dag)?.dependencies;
  if (!Array.isArray(dependencies)) return [];
  const lines: string[] = [];
  for (const entry of dependencies) {
    const dependency = record(entry);
    if (!dependency || typeof dependency.relationType !== "string") continue;
    const id = dependency.relationType;
    const style = dependency.requiredForFillOnly ? "o|..o{" : "||--o{";
    for (const target of kindsOf(dependency.targets).filter((kind) => targetLabel(input, kind) !== undefined)) {
      included.add(id);
      const targetId = identifier(target, "related");
      targets.set(targetId, target);
      lines.push(`  ${targetId} ${style} ${entity} : "${relationLabel(labels, id)}"`);
    }
  }
  return lines;
}

function relationLines(entity: string, input: DiagramInput, targets: Map<string, string>): readonly string[] {
  const included = new Set<string>();
  const labels = new Map(input.relations.map((relation) => [relation.id, relation.label]));
  const dagLines = dagRelationLines(entity, input, labels, included, targets);
  const otherLines = relationTargets(input)
    .filter((link) => !included.has(link.id))
    .map((link) => {
      const id = identifier(link.target, "related");
      targets.set(id, link.target);
      return `  ${entity} o|..o{ ${id} : "${quote(link.label)}"`;
    });
  return [...dagLines, ...otherLines];
}

export interface DiagramInput {
  readonly prefix: string;
  readonly label: string;
  readonly typeLabels: ReadonlyMap<string, string>;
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

// Registered collection presentations define which endpoints belong in the catalog.
function targetLabel(input: DiagramInput, target: string): string | undefined {
  const kind = kindName(target);
  return kind === input.prefix ? input.label : (input.typeLabels.get(target) ?? input.typeLabels.get(kind));
}

function buildLikeC4Schema(input: DiagramInput): string {
  const entity = identifier(input.prefix, "entity");
  const links = relationTargets(input);
  const targets = [...new Set(links.map((link) => link.target))];
  const model = [
    `  ${entity} = entity ${JSON.stringify(input.label)}${input.fields.length ? " {" : ""}`,
    ...(input.fields.length
      ? [
          `    description ${JSON.stringify(input.fields.map((field) => `${field.label}: ${field.kind}`).join(" · "))}`,
          "  }",
        ]
      : []),
    ...targets
      .filter((t) => identifier(t, "related") !== entity)
      .flatMap((target) => {
        const label = targetLabel(input, target);
        return label === undefined ? [] : [`  ${identifier(target, "related")} = entity ${JSON.stringify(label)}`];
      }),
    ...links
      .filter((link) => identifier(link.target, "related") !== entity)
      .map((link) => `  ${entity} -> ${identifier(link.target, "related")} ${JSON.stringify(link.label)}`),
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
    `    title ${JSON.stringify(input.label)}`,
    "    include *",
    "  }",
    "}",
  ].join("\n");
}

type ArchifySide = "top" | "bottom" | "left" | "right";

function archifyRelationship(
  entity: string,
  link: { readonly target: string; readonly label: string },
  sides?: { readonly fromSide: ArchifySide; readonly toSide: ArchifySide },
) {
  return {
    from: entity,
    to: identifier(link.target, "related"),
    label: link.label,
    fromCardinality: "many",
    toCardinality: "many",
    fromOptional: true,
    toOptional: true,
    ...(sides ? { fromSide: sides.fromSide, toSide: sides.toSide } : {}),
  };
}

function isSelfRelation(prefix: string, entity: string, target: string): boolean {
  return kindName(target) === prefix || identifier(target, "related") === entity;
}

function selfRelationNotice(label: string, selfLinks: readonly { readonly label: string }[]): string | undefined {
  if (selfLinks.length === 0) return undefined;
  return t("archify-self-relations-notice", {
    relations: selfLinks.map((link) => `${label} → ${label}: ${link.label}`).join(", "),
  });
}

function archifyVerticalSideCapacity(fieldCount: number): number {
  const height = 30 + Math.max(1, fieldCount) * 20 + 6;
  return Math.max(1, 1 + Math.floor(Math.max(0, height - 32) / 14));
}

interface ArchifyBuckets {
  readonly right: string[];
  readonly left: string[];
  readonly top: string[];
  readonly bottom: string[];
}

function fitsVerticalSide(need: number, targetCap: number, used: number, sideCap: number): boolean {
  return need <= targetCap && used + need <= sideCap;
}

function distributeArchifyTargets(
  visible: readonly string[],
  counts: ReadonlyMap<string, number>,
  sideCap: number,
): ArchifyBuckets {
  // Empty target nodes (0 attributes, height 56px) only fit 2 ports on a vertical side.
  // Route targets with more parallel edges to top/bottom (240px wide, up to 15 ports).
  const targetCap = archifyVerticalSideCapacity(0);
  const buckets: ArchifyBuckets = { right: [], left: [], top: [], bottom: [] };
  let rightPorts = 0;
  let leftPorts = 0;
  for (const target of visible) {
    const need = counts.get(target) ?? 1;
    if (rightPorts <= leftPorts && fitsVerticalSide(need, targetCap, rightPorts, sideCap)) {
      buckets.right.push(target);
      rightPorts += need;
    } else if (fitsVerticalSide(need, targetCap, leftPorts, sideCap)) {
      buckets.left.push(target);
      leftPorts += need;
    } else {
      (buckets.top.length <= buckets.bottom.length ? buckets.top : buckets.bottom).push(target);
    }
  }
  return buckets;
}

function archifyGridMetrics(buckets: ArchifyBuckets) {
  const totalCols = Math.max(buckets.left.length > 0 ? 3 : 2, buckets.top.length, buckets.bottom.length);
  const centerCol = Math.floor((totalCols - 1) / 2);
  const mainRow = buckets.top.length > 0 ? 1 : 0;
  return {
    mainRow,
    mainCol: totalCols === 2 ? 0 : centerCol,
    leftCol: Math.max(0, centerCol - 1),
    rightCol: totalCols === 2 ? 1 : Math.min(totalCols - 1, centerCol + 1),
    bottomRow: mainRow + Math.max(buckets.left.length, buckets.right.length, 1),
    useExplicitSides: buckets.top.length > 0 || buckets.bottom.length > 0,
  };
}

function placeArchifyTargets(input: DiagramInput, buckets: ArchifyBuckets, m: ReturnType<typeof archifyGridMetrics>) {
  const entities: Record<string, unknown>[] = [];
  const sides = new Map<string, { readonly fromSide: ArchifySide; readonly toSide: ArchifySide }>();
  const add = (target: string, row: number, col: number, fromSide: ArchifySide, toSide: ArchifySide) => {
    const label = targetLabel(input, target);
    if (label === undefined) return;
    entities.push({ id: identifier(target, "related"), label, row, col, attributes: [] });
    sides.set(target, { fromSide, toSide });
  };
  for (const [i, target] of buckets.right.entries()) add(target, m.mainRow + i, m.rightCol, "right", "left");
  for (const [i, target] of buckets.left.entries()) add(target, m.mainRow + i, m.leftCol, "left", "right");
  for (const [i, target] of buckets.top.entries()) add(target, 0, i, "top", "bottom");
  for (const [i, target] of buckets.bottom.entries()) add(target, m.bottomRow, i, "bottom", "top");
  return { entities, sides };
}

function archifyErdLayout(
  input: DiagramInput,
  entity: string,
  related: readonly string[],
  links: readonly { readonly target: string; readonly label: string }[],
) {
  const visible = related.filter((target) => targetLabel(input, target) !== undefined);
  const counts = new Map<string, number>();
  for (const link of links) counts.set(link.target, (counts.get(link.target) ?? 0) + 1);
  const buckets = distributeArchifyTargets(visible, counts, archifyVerticalSideCapacity(input.fields.length));
  const m = archifyGridMetrics(buckets);
  const placed = placeArchifyTargets(input, buckets, m);
  const maxHorizontalPorts = Math.max(buckets.top.length, buckets.bottom.length);
  const width = maxHorizontalPorts > 15 ? 32 + (maxHorizontalPorts - 1) * 14 : undefined;
  const main = {
    id: entity,
    label: input.label,
    row: m.mainRow,
    col: m.mainCol,
    ...(width === undefined ? {} : { width }),
    attributes: input.fields.map((field) => ({ name: field.label, type: field.kind })),
  };
  return {
    entities: [main, ...placed.entities],
    relationships: links.map((link) =>
      archifyRelationship(entity, link, m.useExplicitSides ? placed.sides.get(link.target) : undefined),
    ),
  };
}

function bundleArchifyLinks(links: readonly { readonly target: string; readonly label: string }[]) {
  const grouped = new Map<string, Set<string>>();
  for (const link of links) {
    const labels = grouped.get(link.target) ?? new Set<string>();
    labels.add(link.label);
    grouped.set(link.target, labels);
  }
  return [...grouped.entries()].map(([target, labels]) => ({ target, label: [...labels].join(", ") }));
}

function archifyErdEngine(input: DiagramInput): DiagramEngineSource {
  const entity = identifier(input.prefix, "entity");
  const allLinks = relationTargets(input);
  const selfLinks = allLinks.filter((link) => isSelfRelation(input.prefix, entity, link.target));
  const links = bundleArchifyLinks(allLinks.filter((link) => !isSelfRelation(input.prefix, entity, link.target)));
  const related = links.map((link) => link.target);
  const { entities, relationships } = archifyErdLayout(input, entity, related, links);
  const source = JSON.stringify(
    {
      schema_version: 1,
      diagram_type: "erd",
      meta: { title: input.label, locale: localization()?.language() ?? "en", output: "diagram.html" },
      layout: { mode: "grid" },
      entities,
      relationships,
    },
    null,
    2,
  );
  const notice = selfRelationNotice(input.label, selfLinks);
  return { id: "archify", label: "Archify", format: "archify", source, ...(notice ? { notice } : {}) };
}

export function schemaNodePrefixes(input: DiagramInput): ReadonlyMap<string, string> {
  const entity = identifier(input.prefix, "entity");
  const targets = new Map(relationTargets(input).map(({ target }) => [identifier(target, "related"), target]));
  relationLines(entity, input, targets);
  targets.delete(entity);
  return new Map([...targets].map(([id, target]) => [id, kindName(target)]));
}

export function buildSchemaDiagram(input: DiagramInput): string {
  const entity = identifier(input.prefix, "entity");
  const title = `  ${entity}["${quote(input.label)}"]`;
  const lines = [HEADER, input.fields.length ? `${title} {` : title];
  for (const field of input.fields) {
    lines.push(`    \`${attributeText(field.kind)}\` \`${attributeText(field.label)}\``);
  }
  if (input.fields.length) lines.push("  }");
  const targets = new Map<string, string>();
  const links = relationLines(entity, input, targets);
  for (const [id, target] of targets) {
    const label = targetLabel(input, target);
    if (id !== entity && label !== undefined) lines.push(`  ${id}["${quote(label)}"]`);
  }
  lines.push(...links);
  return lines.join("\n");
}

export function buildSchemaDiagramEngines(input: DiagramInput): readonly DiagramEngineSource[] {
  return [
    { id: "likec4", label: "LikeC4", format: "likec4", source: buildLikeC4Schema(input) },
    { id: "mermaid", label: "Mermaid", format: "mermaid", source: buildSchemaDiagram(input) },
    archifyErdEngine(input),
  ];
}
