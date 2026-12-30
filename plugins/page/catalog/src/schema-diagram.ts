import { localization } from "@madarch/contract-i18n";
import { record, type UiDiagramRelationGroup } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { CatalogRelation } from "./presentation.ts";

export interface FieldEntry {
  readonly name: string;
  readonly label: string;
  readonly kind: string;
  readonly rules?: readonly string[];
  readonly purpose?: string;
}

export type RelationDirection = "outgoing" | "inverse";

export interface SchemaRelationLink {
  readonly id: string;
  readonly direction: RelationDirection;
  readonly target: string;
  readonly label: string;
}

export interface SchemaRelationGroupTarget {
  readonly id: string;
  readonly prefix: string;
  readonly label: string;
}

export interface SchemaRelationGroup extends Omit<UiDiagramRelationGroup, "targets"> {
  readonly targets: readonly SchemaRelationGroupTarget[];
}

const HEADER = "erDiagram";
const RELATION_GROUP_THRESHOLD = 4;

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

function relationEndpointTargets(
  prefix: string,
  pair: unknown,
): readonly { readonly direction: RelationDirection; readonly target: string }[] {
  if (!Array.isArray(pair)) return [];
  const fromRaw = kindsOf(pair[0]);
  const toRaw = kindsOf(pair[1]);
  const fromNames = fromRaw.map(kindName);
  const toNames = toRaw.map(kindName);
  const out: { direction: RelationDirection; target: string }[] = [];
  if (fromNames.includes(prefix)) {
    for (const target of toRaw) out.push({ direction: "outgoing", target });
  }
  if (toNames.includes(prefix)) {
    for (const target of fromRaw) out.push({ direction: "inverse", target });
  }
  return out;
}

function readDirectedTarget(item: unknown, endpoint: "from" | "to") {
  const edge = record(item);
  const id = edge?.relation;
  const type = edge?.[endpoint];
  return typeof id === "string" && typeof type === "string" ? { id, type } : undefined;
}

function directedLabel(directed: Record<string, unknown>, side: RelationDirection, id: string, edge: unknown) {
  const direction = side === "outgoing" ? "forward" : "inverse";
  const endpoints = record(edge);
  const label = record(directed.labels)?.[JSON.stringify([direction, id, endpoints?.from, endpoints?.to])];
  return typeof label === "string" ? label : undefined;
}

function normalizedTargets(schema: Record<string, unknown>): readonly SchemaRelationLink[] | undefined {
  const directed = record(schema.directedRelations);
  if (!directed) return undefined;
  const targets = new Map<string, SchemaRelationLink>();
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
      targets.set(JSON.stringify([side, id, type]), { id, direction: side, target: type, label });
    }
  }
  return [...targets.values()];
}

function endpointTargets(input: DiagramInput): readonly SchemaRelationLink[] {
  const { prefix, schema, relations } = input;
  const endpoints = record(record(schema.relations)?.endpoints) ?? {};
  const labels = new Map(relations.map((rel) => [rel.id, rel.label]));
  const ids = new Set([...Object.keys(endpoints), ...labels.keys()]);
  const out = new Map<string, SchemaRelationLink>();
  for (const id of ids) {
    for (const item of relationEndpointTargets(prefix, endpoints[id])) {
      if (targetLabel(input, item.target) === undefined) continue;
      const fallback = t(item.direction === "outgoing" ? "relations-outgoing" : "relations-incoming");
      out.set(JSON.stringify([item.direction, id, item.target]), {
        id,
        direction: item.direction,
        target: item.target,
        label: labels.get(id) ?? fallback,
      });
    }
  }
  return [...out.values()];
}

function relationTargets(input: DiagramInput): readonly SchemaRelationLink[] {
  const normalized = normalizedTargets(input.schema);
  if (normalized) return normalized.filter(({ target }) => targetLabel(input, target) !== undefined);
  return endpointTargets(input);
}

function relationLabel(labels: ReadonlyMap<string, string>, id: string): string {
  return quote(labels.get(id) ?? t("relations-incoming"));
}

interface DagEdgeEntry {
  readonly id: string;
  readonly target: string;
  readonly style: string;
  readonly label: string;
}

function collectDagEdges(input: DiagramInput, labels: ReadonlyMap<string, string>): readonly DagEdgeEntry[] {
  const dependencies = record(input.schema.dag)?.dependencies;
  if (!Array.isArray(dependencies)) return [];
  const edges: DagEdgeEntry[] = [];
  for (const entry of dependencies) {
    const dependency = record(entry);
    if (!dependency || typeof dependency.relationType !== "string") continue;
    const id = dependency.relationType;
    const style = dependency.requiredForFillOnly ? "o|..o{" : "||--o{";
    const label = relationLabel(labels, id);
    for (const target of kindsOf(dependency.targets).filter((kind) => targetLabel(input, kind) !== undefined)) {
      edges.push({ id, target, style, label });
    }
  }
  return edges;
}

interface PartitionedRelations {
  readonly groups: readonly SchemaRelationGroup[];
  readonly ungroupedLinks: readonly SchemaRelationLink[];
  readonly selfLinks: readonly SchemaRelationLink[];
  readonly dagEdges: readonly DagEdgeEntry[];
  readonly replaceViewport: boolean;
}

function groupNodeLabel(group: SchemaRelationGroup): string {
  return `${group.heading} (${String(group.targets.length)})`;
}

function recordEdgeDegree(degrees: Map<string, Set<string>>, targetId: string, edgeKey: string): void {
  const existing = degrees.get(targetId) ?? new Set<string>();
  existing.add(edgeKey);
  degrees.set(targetId, existing);
}

function linkKey(link: SchemaRelationLink): string {
  return JSON.stringify([link.direction, link.id, link.target, link.label]);
}

function recordDagDegrees(
  degrees: Map<string, Set<string>>,
  candidateLinks: readonly SchemaRelationLink[],
  dagEdges: readonly DagEdgeEntry[],
): void {
  const candidateTargets = new Set(
    candidateLinks.map((link) => JSON.stringify([link.id, identifier(link.target, "related")])),
  );
  for (const edge of dagEdges) {
    const targetId = identifier(edge.target, "related");
    if (!candidateTargets.has(JSON.stringify([edge.id, targetId])))
      recordEdgeDegree(degrees, targetId, `dag:${edge.id}`);
  }
}

function leafBuckets(
  candidateLinks: readonly SchemaRelationLink[],
  dagEdges: readonly DagEdgeEntry[],
): ReadonlyMap<string, readonly SchemaRelationLink[]> {
  const degrees = new Map<string, Set<string>>();
  recordDagDegrees(degrees, candidateLinks, dagEdges);
  for (const link of candidateLinks) {
    recordEdgeDegree(degrees, identifier(link.target, "related"), `${link.direction}:${link.id}`);
  }
  const buckets = new Map<string, SchemaRelationLink[]>();
  for (const link of candidateLinks) {
    if ((degrees.get(identifier(link.target, "related"))?.size ?? 0) !== 1) continue;
    const key = JSON.stringify([link.direction, link.id, link.label]);
    const list = buckets.get(key) ?? [];
    list.push(link);
    buckets.set(key, list);
  }
  return buckets;
}

function buildRelationGroup(input: DiagramInput, list: readonly SchemaRelationLink[]): SchemaRelationGroup | undefined {
  const first = list[0];
  if (!first) return undefined;
  const uniqueByTarget = new Map<string, SchemaRelationGroupTarget>();
  for (const item of list) {
    const targetId = identifier(item.target, "related");
    const label = targetLabel(input, item.target);
    if (label !== undefined) uniqueByTarget.set(targetId, { id: targetId, prefix: kindName(item.target), label });
  }
  if (uniqueByTarget.size < RELATION_GROUP_THRESHOLD) return undefined;
  return {
    id: identifier(`${first.id}_${first.direction}_group`, "group"),
    origin: input.label,
    relation: first.label,
    heading: t("relation-group-heading"),
    direction: first.direction,
    targets: [...uniqueByTarget.values()],
  };
}

function dagEdgeKey(id: string, target: string): string {
  return JSON.stringify(["inverse", id, identifier(target, "related")]);
}

function filterDagCandidates(
  externalLinks: readonly SchemaRelationLink[],
  dagEdges: readonly DagEdgeEntry[],
  includeDag: boolean,
): readonly SchemaRelationLink[] {
  if (!includeDag) return externalLinks;
  const includedDag = new Set(dagEdges.map((edge) => dagEdgeKey(edge.id, edge.target)));
  return externalLinks.filter(
    (link) => !includedDag.has(JSON.stringify([link.direction, link.id, identifier(link.target, "related")])),
  );
}

function partitionRelations(input: DiagramInput, includeDag: boolean): PartitionedRelations {
  const entity = identifier(input.prefix, "entity");
  const allLinks = relationTargets(input);
  const selfLinks = allLinks.filter((link) => isSelfRelation(input.prefix, entity, link.target));
  const externalLinks = allLinks.filter((link) => !isSelfRelation(input.prefix, entity, link.target));
  const labels = new Map(input.relations.map((relation) => [relation.id, relation.label]));
  const rawDagEdges = includeDag ? collectDagEdges(input, labels) : [];
  const candidateLinks = filterDagCandidates(externalLinks, rawDagEdges, includeDag);

  const groupedKeys = new Set<string>();
  const groupedDagTargets = new Set<string>();
  const groups: SchemaRelationGroup[] = [];
  for (const list of leafBuckets(candidateLinks, rawDagEdges).values()) {
    const group = buildRelationGroup(input, list);
    if (!group) continue;
    for (const item of list) {
      groupedKeys.add(linkKey(item));
      groupedDagTargets.add(JSON.stringify([item.id, identifier(item.target, "related")]));
    }
    groups.push(group);
  }
  const dagEdges = rawDagEdges.filter(
    (edge) => !groupedDagTargets.has(JSON.stringify([edge.id, identifier(edge.target, "related")])),
  );
  const ungroupedLinks = candidateLinks.filter((link) => !groupedKeys.has(linkKey(link)));
  const replaceViewport =
    input.fields.length === 0 && groups.length > 0 && ungroupedLinks.length === 0 && dagEdges.length === 0;
  return { groups, ungroupedLinks, selfLinks, dagEdges, replaceViewport };
}

function relationLines(
  entity: string,
  partition: PartitionedRelations,
  targets: Map<string, string>,
  groupNodes: Map<string, string>,
  includeGroups: boolean,
): readonly string[] {
  const dagLines = partition.dagEdges.map((edge) => {
    const targetId = identifier(edge.target, "related");
    targets.set(targetId, edge.target);
    return `  ${targetId} ${edge.style} ${entity} : "${edge.label}"`;
  });
  const groupLines = includeGroups
    ? partition.groups.map((group) => {
        groupNodes.set(group.id, groupNodeLabel(group));
        return group.direction === "inverse"
          ? `  ${group.id} o|..o{ ${entity} : "${quote(group.relation)}"`
          : `  ${entity} o|..o{ ${group.id} : "${quote(group.relation)}"`;
      })
    : [];
  const otherLines = partition.ungroupedLinks.map((link) => {
    const id = identifier(link.target, "related");
    targets.set(id, link.target);
    return link.direction === "inverse"
      ? `  ${id} o|..o{ ${entity} : "${quote(link.label)}"`
      : `  ${entity} o|..o{ ${id} : "${quote(link.label)}"`;
  });
  return [...dagLines, ...groupLines, ...otherLines];
}

export interface DiagramInput {
  readonly prefix: string;
  readonly label: string;
  readonly typeLabels: ReadonlyMap<string, string>;
  readonly typeFields?: ReadonlyMap<string, readonly FieldEntry[]>;
  readonly schema: Record<string, unknown>;
  readonly fields: readonly FieldEntry[];
  readonly relations: readonly CatalogRelation[];
}

export interface DiagramEngineSource {
  readonly id: "likec4" | "mermaid" | "archify";
  readonly label: string;
  readonly format: "likec4" | "mermaid" | "archify";
  readonly source: string;
  readonly viewportSource?: string;
  readonly notice?: string;
  readonly relationGroups?: readonly SchemaRelationGroup[];
  readonly replaceViewport?: boolean;
}

// Registered collection presentations define which endpoints belong in the catalog.
function targetLabel(input: DiagramInput, target: string): string | undefined {
  const kind = kindName(target);
  return kind === input.prefix ? input.label : (input.typeLabels.get(target) ?? input.typeLabels.get(kind));
}

function targetFields(input: DiagramInput, target: string): readonly FieldEntry[] {
  return input.typeFields?.get(target) ?? input.typeFields?.get(kindName(target)) ?? [];
}

function likeC4ModelLines(
  input: DiagramInput,
  entity: string,
  partition: PartitionedRelations,
  includeGroups: boolean,
): readonly string[] {
  const links = partition.ungroupedLinks;
  const targets = [...new Set(links.map((link) => link.target))];
  const groupDecls = includeGroups
    ? partition.groups.flatMap((group) => [
        `  ${group.id} = entity ${JSON.stringify(groupNodeLabel(group))} {`,
        `    description ${JSON.stringify(group.targets.map((item) => item.label).join(", "))}`,
        "  }",
      ])
    : [];
  const groupEdges = includeGroups
    ? partition.groups.map((group) =>
        group.direction === "inverse"
          ? `  ${group.id} -> ${entity} ${JSON.stringify(group.relation)}`
          : `  ${entity} -> ${group.id} ${JSON.stringify(group.relation)}`,
      )
    : [];
  const entityDecls = targets
    .filter((t) => identifier(t, "related") !== entity)
    .flatMap((target) => {
      const label = targetLabel(input, target);
      return label === undefined ? [] : [`  ${identifier(target, "related")} = entity ${JSON.stringify(label)}`];
    });
  const entityEdges = links
    .filter((link) => identifier(link.target, "related") !== entity)
    .map((link) =>
      link.direction === "inverse"
        ? `  ${identifier(link.target, "related")} -> ${entity} ${JSON.stringify(link.label)}`
        : `  ${entity} -> ${identifier(link.target, "related")} ${JSON.stringify(link.label)}`,
    );
  return [...groupDecls, ...entityDecls, ...groupEdges, ...entityEdges];
}

function buildLikeC4Schema(input: DiagramInput, partition: PartitionedRelations, includeGroups = true): string {
  const entity = identifier(input.prefix, "entity");
  const model = [
    `  ${entity} = entity ${JSON.stringify(input.label)}${input.fields.length ? " {" : ""}`,
    ...(input.fields.length
      ? [
          `    description ${JSON.stringify(input.fields.map((field) => `${field.label}: ${field.kind}`).join(" · "))}`,
          "  }",
        ]
      : []),
    ...likeC4ModelLines(input, entity, partition, includeGroups),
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

interface ArchifyLink {
  readonly target: string;
  readonly label: string;
  readonly direction?: RelationDirection;
}

// Archify anchors straight routes at their source; move vertical labels into the gap.
function archifyLabelOffset(side: ArchifySide): { readonly labelDy?: number } {
  if (side === "bottom") return { labelDy: 34 };
  if (side === "top") return { labelDy: -14 };
  return {};
}

function archifyRelationship(
  entity: string,
  link: ArchifyLink,
  sides?: { readonly fromSide: ArchifySide; readonly toSide: ArchifySide },
) {
  const targetId = identifier(link.target, "related");
  const inverse = link.direction === "inverse";
  return {
    from: inverse ? targetId : entity,
    to: inverse ? entity : targetId,
    label: link.label,
    fromCardinality: "many",
    toCardinality: "many",
    fromOptional: true,
    toOptional: true,
    ...(sides
      ? {
          fromSide: inverse ? sides.toSide : sides.fromSide,
          toSide: inverse ? sides.fromSide : sides.toSide,
          ...archifyLabelOffset(inverse ? sides.toSide : sides.fromSide),
        }
      : {}),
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

function archifyWidthForPorts(portCount: number): number | undefined {
  return portCount > 15 ? 32 + (portCount - 1) * 14 : undefined;
}

interface ArchifyBuckets {
  readonly right: string[];
  readonly left: string[];
  readonly top: string[];
  readonly bottom: string[];
}

function fitsVerticalSide(need: number, targetCap: number, used: number, sideCap: number): boolean {
  return need === 1 && need <= targetCap && used + need <= sideCap;
}

function distributeArchifyTargets(
  visible: readonly string[],
  counts: ReadonlyMap<string, number>,
  targetFieldCounts: ReadonlyMap<string, number>,
  sideCap: number,
): ArchifyBuckets {
  const buckets: ArchifyBuckets = { right: [], left: [], top: [], bottom: [] };
  let rightPorts = 0;
  let leftPorts = 0;
  let topPorts = 0;
  let bottomPorts = 0;
  for (const target of visible) {
    const need = counts.get(target) ?? 1;
    const targetCap = archifyVerticalSideCapacity(targetFieldCounts.get(target) ?? 0);
    if (rightPorts <= leftPorts && fitsVerticalSide(need, targetCap, rightPorts, sideCap)) {
      buckets.right.push(target);
      rightPorts += need;
    } else if (fitsVerticalSide(need, targetCap, leftPorts, sideCap)) {
      buckets.left.push(target);
      leftPorts += need;
    } else if (topPorts <= bottomPorts) {
      buckets.top.push(target);
      topPorts += need;
    } else {
      buckets.bottom.push(target);
      bottomPorts += need;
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

function placeArchifyTargets(
  input: DiagramInput,
  buckets: ArchifyBuckets,
  m: ReturnType<typeof archifyGridMetrics>,
  counts: ReadonlyMap<string, number>,
  extraLabels: ReadonlyMap<string, string>,
) {
  const entities: Record<string, unknown>[] = [];
  const sides = new Map<string, { readonly fromSide: ArchifySide; readonly toSide: ArchifySide }>();
  const add = (target: string, row: number, col: number, fromSide: ArchifySide, toSide: ArchifySide) => {
    const label = extraLabels.get(target) ?? targetLabel(input, target);
    if (label === undefined) return;
    const width = archifyWidthForPorts(counts.get(target) ?? 1);
    const attributes = extraLabels.has(target)
      ? []
      : targetFields(input, target).map((field) => ({ name: field.label, type: field.kind }));
    entities.push({
      id: identifier(target, "related"),
      label,
      row,
      col,
      ...(width === undefined ? {} : { width }),
      attributes,
    });
    sides.set(target, { fromSide, toSide });
  };
  for (const [i, target] of buckets.right.entries()) add(target, m.mainRow + i, m.rightCol, "right", "left");
  for (const [i, target] of buckets.left.entries()) add(target, m.mainRow + i, m.leftCol, "left", "right");
  for (const [i, target] of buckets.top.entries()) add(target, 0, i, "top", "bottom");
  for (const [i, target] of buckets.bottom.entries()) add(target, m.bottomRow, i, "bottom", "top");
  return { entities, sides };
}

function countLinksByTarget(links: readonly ArchifyLink[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const link of links) counts.set(link.target, (counts.get(link.target) ?? 0) + 1);
  return counts;
}

function archifyErdLayout(
  input: DiagramInput,
  entity: string,
  related: readonly string[],
  links: readonly ArchifyLink[],
  extraLabels: ReadonlyMap<string, string>,
) {
  const visible = [...new Set(related)].filter(
    (target) => extraLabels.has(target) || targetLabel(input, target) !== undefined,
  );
  const counts = countLinksByTarget(links);
  const targetFieldCounts = new Map(
    visible.map((target) => [target, extraLabels.has(target) ? 0 : targetFields(input, target).length]),
  );
  const buckets = distributeArchifyTargets(
    visible,
    counts,
    targetFieldCounts,
    archifyVerticalSideCapacity(input.fields.length),
  );
  const m = archifyGridMetrics(buckets);
  const placed = placeArchifyTargets(input, buckets, m, counts, extraLabels);
  const topPorts = buckets.top.reduce((sum, target) => sum + (counts.get(target) ?? 1), 0);
  const bottomPorts = buckets.bottom.reduce((sum, target) => sum + (counts.get(target) ?? 1), 0);
  const width = archifyWidthForPorts(Math.max(topPorts, bottomPorts));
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

function bundleArchifyLinks(links: readonly ArchifyLink[]): readonly ArchifyLink[] {
  const grouped = new Map<string, { target: string; labels: Set<string>; direction?: RelationDirection }>();
  for (const link of links) {
    const key = JSON.stringify([link.target, link.direction ?? "outgoing"]);
    const entry = grouped.get(key) ?? {
      target: link.target,
      labels: new Set<string>(),
      ...(link.direction ? { direction: link.direction } : {}),
    };
    entry.labels.add(link.label);
    grouped.set(key, entry);
  }
  return [...grouped.values()].map(({ target, labels, direction }) => ({
    target,
    label: [...labels].join(", "),
    ...(direction ? { direction } : {}),
  }));
}

function groupMeta(partition: PartitionedRelations) {
  return partition.groups.length > 0
    ? { relationGroups: partition.groups, replaceViewport: partition.replaceViewport }
    : {};
}

function buildArchifySource(
  input: DiagramInput,
  entity: string,
  links: readonly ArchifyLink[],
  extraLabels: ReadonlyMap<string, string>,
): string {
  const bundled = bundleArchifyLinks(links);
  const { entities, relationships } = archifyErdLayout(
    input,
    entity,
    bundled.map((link) => link.target),
    bundled,
    extraLabels,
  );
  return JSON.stringify(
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
}

function archifyErdEngine(input: DiagramInput, partition: PartitionedRelations): DiagramEngineSource {
  const entity = identifier(input.prefix, "entity");
  const extraLabels = new Map(partition.groups.map((group) => [group.id, groupNodeLabel(group)]));
  const groupLinks: ArchifyLink[] = partition.groups.map((group) => ({
    target: group.id,
    label: group.relation,
    direction: group.direction,
  }));
  const source = buildArchifySource(input, entity, [...groupLinks, ...partition.ungroupedLinks], extraLabels);
  const hasViewportOverride = partition.groups.length > 0 && !partition.replaceViewport;
  const viewportSource = hasViewportOverride
    ? buildArchifySource(input, entity, partition.ungroupedLinks, new Map())
    : undefined;
  const notice = selfRelationNotice(input.label, partition.selfLinks);
  return {
    id: "archify",
    label: "Archify",
    format: "archify",
    source,
    ...(viewportSource ? { viewportSource } : {}),
    ...(notice ? { notice } : {}),
    ...groupMeta(partition),
  };
}

function mermaidEntityLines(id: string, label: string, fields: readonly FieldEntry[]): readonly string[] {
  const title = `  ${id}["${quote(label)}"]`;
  if (fields.length === 0) return [title];
  return [
    `${title} {`,
    ...fields.map((field) => `    \`${attributeText(field.kind)}\` \`${attributeText(field.label)}\``),
    "  }",
  ];
}

function buildMermaidWithPartition(input: DiagramInput, partition: PartitionedRelations, includeGroups = true): string {
  const entity = identifier(input.prefix, "entity");
  const lines = [HEADER, ...mermaidEntityLines(entity, input.label, input.fields)];
  const targets = new Map<string, string>();
  const groupNodes = new Map<string, string>();
  const links = relationLines(entity, partition, targets, groupNodes, includeGroups);
  for (const [id, label] of groupNodes) {
    lines.push(`  ${id}["${quote(label)}"]`);
  }
  for (const [id, target] of targets) {
    const label = targetLabel(input, target);
    if (id !== entity && label !== undefined) lines.push(...mermaidEntityLines(id, label, targetFields(input, target)));
  }
  lines.push(...links);
  return lines.join("\n");
}

export function schemaNodePrefixes(input: DiagramInput): ReadonlyMap<string, string> {
  const entity = identifier(input.prefix, "entity");
  const partition = partitionRelations(input, true);
  const targets = new Map(relationTargets(input).map(({ target }) => [identifier(target, "related"), target]));
  for (const edge of partition.dagEdges) targets.set(identifier(edge.target, "related"), edge.target);
  targets.delete(entity);
  return new Map([...targets].map(([id, target]) => [id, kindName(target)]));
}

export function buildSchemaDiagram(input: DiagramInput): string {
  return buildMermaidWithPartition(input, partitionRelations(input, true));
}

export function buildSchemaDiagramEngines(input: DiagramInput): readonly DiagramEngineSource[] {
  const plainPartition = partitionRelations(input, false);
  const mermaidPartition = partitionRelations(input, true);
  const plainOverride = plainPartition.groups.length > 0 && !plainPartition.replaceViewport;
  const mermaidOverride = mermaidPartition.groups.length > 0 && !mermaidPartition.replaceViewport;
  return [
    {
      id: "likec4",
      label: "LikeC4",
      format: "likec4",
      source: buildLikeC4Schema(input, plainPartition),
      ...(plainOverride ? { viewportSource: buildLikeC4Schema(input, plainPartition, false) } : {}),
      ...groupMeta(plainPartition),
    },
    {
      id: "mermaid",
      label: "Mermaid",
      format: "mermaid",
      source: buildMermaidWithPartition(input, mermaidPartition),
      ...(mermaidOverride ? { viewportSource: buildMermaidWithPartition(input, mermaidPartition, false) } : {}),
      ...groupMeta(mermaidPartition),
    },
    archifyErdEngine(input, plainPartition),
  ];
}
