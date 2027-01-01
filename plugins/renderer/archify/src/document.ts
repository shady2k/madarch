import type { JsonValue } from "@madarch/contract-object";
import type { ErdDocument, GraphEdgeData, GraphNodeData } from "@madarch/contract-renderer";
import { normalizeArchifyText, truncateArchifyText } from "./normalize.ts";

function safeId(raw: string, index: number): string {
  const clean = raw.replace(/[^A-Za-z0-9_-]/g, "_");
  return clean ? `node_${clean}` : `c${String(index)}`;
}

function archifyLocale(language?: string): "en" | "ru" {
  return language?.startsWith("ru") ? "ru" : "en";
}

function buildSubtitle(nodeCount: number, edgeCount: number, locale: "en" | "ru"): string {
  if (locale === "ru") return `Узлы: ${String(nodeCount)} · Связи: ${String(edgeCount)}`;
  const nWord = nodeCount === 1 ? "node" : "nodes";
  const eWord = edgeCount === 1 ? "relation" : "relations";
  return `${String(nodeCount)} ${nWord} · ${String(edgeCount)} ${eWord}`;
}

function architectureComponent(node: GraphNodeData, id: string, index: number, cols: number) {
  const rawLabel = normalizeArchifyText(node.label || node.id);
  const label = truncateArchifyText(rawLabel, Math.floor((200 + 8) / 6.6));
  const sublabel = truncateArchifyText(node.title ?? node.kind, Math.floor((200 - 8) / 3.6));
  return {
    id,
    type: index === 0 ? "cloud" : "backend",
    label,
    sublabel,
    ...(label !== rawLabel && rawLabel.length > 0 ? { explanation: rawLabel.slice(0, 1200) } : {}),
    pos: [(index % cols) * 280, Math.floor(index / cols) * 140],
    size: [200, 64],
  };
}

export function buildArchitectureDocument(
  nodes: readonly GraphNodeData[],
  edges: readonly GraphEdgeData[],
  title = "Architecture",
  language?: string,
): Readonly<Record<string, JsonValue>> {
  const locale = archifyLocale(language);
  const idMap = new Map<string, string>();
  const cols = Math.max(1, Math.ceil(Math.sqrt(nodes.length)));
  const components = nodes.map((node, index) => {
    const id = safeId(node.id, index);
    idMap.set(node.id, id);
    return architectureComponent(node, id, index, cols);
  });
  const connections = edges.flatMap((edge, index) => {
    const from = idMap.get(edge.from);
    const to = idMap.get(edge.to);
    if (!from || !to) return [];
    return [{ id: `e${String(index)}`, from, to, ...(edge.label ? { label: edge.label } : {}), route: "auto" }];
  });
  return {
    schema_version: 1,
    diagram_type: "architecture",
    meta: { title, subtitle: buildSubtitle(nodes.length, connections.length, locale), locale, output: "diagram.html" },
    components,
    connections,
  };
}

export function buildErdDocument(erd: ErdDocument, language?: string): Readonly<Record<string, JsonValue>> {
  const locale = archifyLocale(language);
  const cols = Math.max(1, Math.ceil(Math.sqrt(erd.entities.length)));
  return {
    schema_version: 1,
    diagram_type: "erd",
    meta: { title: erd.title ?? "Entity-Relationship Diagram", locale, output: "diagram.html" },
    entities: erd.entities.map((entity, index) => ({
      id: entity.id,
      label: entity.label,
      pos: [(index % cols) * 320, Math.floor(index / cols) * 240],
      attributes: entity.attributes.map((attr) => ({
        name: attr.name,
        ...(attr.type !== undefined ? { type: attr.type } : {}),
        ...(attr.key !== undefined ? { key: attr.key.map((k) => k.toLowerCase()) } : {}),
        ...(attr.references !== undefined ? { references: attr.references } : {}),
      })),
    })),
    relationships: erd.relationships.map((rel) => ({
      from: rel.from,
      to: rel.to,
      ...(rel.label !== undefined ? { label: rel.label } : {}),
      ...(rel.fromCardinality !== undefined ? { fromCardinality: rel.fromCardinality } : {}),
      ...(rel.toCardinality !== undefined ? { toCardinality: rel.toCardinality } : {}),
      ...(rel.fromOptional !== undefined ? { fromOptional: rel.fromOptional } : {}),
      ...(rel.toOptional !== undefined ? { toOptional: rel.toOptional } : {}),
    })),
  };
}
