import { createHash } from "node:crypto";
import { findNode, type Snapshot } from "./snapshot.ts";

export interface ImpactInput {
  id: string;
  direction?: "dependents" | "dependencies" | "both";
  depth?: number;
  to?: string;
  edgeTypes?: string[];
  entityTypes?: string[];
  limit?: number;
  cursor?: string;
}

interface Step {
  from: string;
  relation: string;
  to: string;
  reversed: boolean;
}

function visibleEdge(snapshot: Snapshot, fields: Readonly<Record<string, unknown>>, selected?: Set<string>) {
  const { fromId, toId, relationType } = fields;
  if (typeof fromId !== "string" || typeof toId !== "string" || typeof relationType !== "string") return;
  if (!snapshot.nodes.has(fromId) || !snapshot.nodes.has(toId) || (selected && !selected.has(relationType))) return;
  return { fromId, toId, relationType };
}

function adjacency(snapshot: Snapshot, input: ImpactInput) {
  const edges = new Map<string, Step[]>();
  const selected = input.edgeTypes && new Set(input.edgeTypes);
  function connect(step: Step) {
    const list = edges.get(step.from) ?? [];
    list.push(step);
    edges.set(step.from, list);
  }
  for (const [, { fields }] of [...snapshot.edges].sort(([a], [b]) => (a < b ? -1 : Number(a !== b)))) {
    const edge = visibleEdge(snapshot, fields, selected);
    if (!edge) continue;
    const { fromId, toId, relationType } = edge;
    if (input.direction !== "dependents") connect({ from: fromId, relation: relationType, to: toId, reversed: false });
    if (input.direction !== "dependencies") connect({ from: toId, relation: relationType, to: fromId, reversed: true });
  }
  return edges;
}

function traverse(start: string, target: string | undefined, edges: Map<string, Step[]>, maxDepth: number) {
  const reached = new Map([[start, { depth: 0, path: [] as Step[] }]]);
  for (const [id, { depth, path }] of reached) {
    if (id === target) break;
    if (depth === maxDepth) continue;
    for (const step of edges.get(id) ?? []) {
      if (!reached.has(step.to)) reached.set(step.to, { depth: depth + 1, path: [...path, step] });
    }
  }
  return reached;
}

function entityType(snapshot: Snapshot, id: string) {
  const fields = snapshot.nodes.get(id)?.fields;
  const type = fields?.entityType ?? fields?.kind;
  return typeof type === "string" ? type : "unknown";
}

function snapshotRevision(snapshot: Snapshot) {
  const nodes = [...snapshot.nodes.keys()]
    .sort()
    .map((id) => [
      id,
      entityType(snapshot, id),
      snapshot.nodes.get(id)?.fields.key ?? snapshot.nodes.get(id)?.fields.identifier,
    ]);
  const relationships = [...snapshot.edges.keys()].sort().map((id) => {
    const fields = snapshot.edges.get(id)?.fields;
    return [id, fields?.fromId, fields?.toId, fields?.relationType];
  });
  return createHash("sha256")
    .update(JSON.stringify([nodes, relationships]))
    .digest("hex");
}

function requireNode(snapshot: Snapshot, id: string, role: string): string {
  const node = findNode(snapshot, id)?.fields.id;
  if (typeof node !== "string") throw new Error("Unknown impact " + role);
  return node;
}

export function analyzeImpact(snapshot: Snapshot, input: ImpactInput) {
  const start = requireNode(snapshot, input.id, "source");
  const target = input.to === undefined ? undefined : requireNode(snapshot, input.to, "target");
  const depth = input.depth ?? (target === undefined ? 3 : 20);
  const reached = traverse(start, target, adjacency(snapshot, input), depth);
  return {
    revision: snapshotRevision(snapshot),
    ...summarizeImpact(snapshot, reached, target, start, input.entityTypes),
  };
}

function summarizeImpact(
  snapshot: Snapshot,
  reached: ReturnType<typeof traverse>,
  target: string | undefined,
  start: string,
  entityTypes: string[] | undefined,
) {
  const matchesTarget = target === undefined ? (id: string) => id !== start : (id: string) => id === target;
  const items = [];
  const countsByDepth = new Map<number, number>();
  const countsByType = new Map<string, number>();
  const selected = new Set(entityTypes);
  for (const [id, item] of reached) {
    if (!matchesTarget(id)) continue;
    const type = entityType(snapshot, id);
    if (entityTypes !== undefined && !selected.has(type)) continue;
    countsByDepth.set(item.depth, (countsByDepth.get(item.depth) ?? 0) + 1);
    countsByType.set(type, (countsByType.get(type) ?? 0) + 1);
    items.push({ id, type, ...item });
  }
  return {
    countsByDepth: Object.fromEntries(countsByDepth),
    countsByType: Object.fromEntries(countsByType),
    items,
  };
}
