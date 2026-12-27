import { findNode, record, summary, withoutEvidence, type Entry, type Snapshot } from "./snapshot.ts";

export function schemaFor(snapshot: Snapshot) {
  const types = new Map<unknown, { count: number; fields: Set<string>; kinds: Set<unknown> }>();
  for (const node of snapshot.nodes.values()) {
    const { type } = summary(node);
    const entry = types.get(type) ?? { count: 0, fields: new Set<string>(), kinds: new Set<unknown>() };
    entry.count++;
    for (const field of Object.keys(node.fields)) entry.fields.add(field);
    if (node.fields.kind !== undefined) entry.kinds.add(node.fields.kind);
    types.set(type, entry);
  }
  return {
    types: [...types].map(([type, { count, fields, kinds }]) => ({
      type,
      count,
      fields: [...fields].sort(),
      kinds: [...kinds],
    })),
    relations: [...new Set([...snapshot.edges.values()].map(({ fields }) => fields.relationType))].sort(),
  };
}

export type Direction = "in" | "out" | "both";
export const DEFAULT_SHOW_LIMIT = 25;
export const MAX_SHOW_LIMIT = 100;

type Section = "fields" | "edges" | "backlinks" | "evidence";

export function adjacent(snapshot: Snapshot, ids: Set<unknown>, direction: Direction) {
  return [...snapshot.edges.values()].filter(
    ({ fields }) => (direction !== "in" && ids.has(fields.fromId)) || (direction !== "out" && ids.has(fields.toId)),
  );
}

export function projectEdge(snapshot: Snapshot, edge: Entry, origin: unknown, includeEvidence: boolean) {
  const { id, fromId, toId, relationType, note } = edge.fields;
  const neighbor = snapshot.nodes.get(String(fromId === origin ? toId : fromId));
  const { type, title } = neighbor ? summary(neighbor) : { type: undefined, title: undefined };
  const { source, path, lineStart, commitSha, verifiedAt } = edge.evidence;
  return {
    id,
    fromId,
    toId,
    relationType,
    ...(neighbor ? { neighbor: { type, title } } : {}),
    ...(typeof note === "string" ? { note: previewText(note) } : {}),
    ...(includeEvidence ? { evidence: { source, path, lineStart, commitSha, verifiedAt } } : {}),
  };
}

function pageInfo(total: number, shown: number) {
  return { total, hasMore: total > shown };
}

function walk(snapshot: Snapshot, id: unknown, depth: number, direction: Direction) {
  const visited = new Set([id]);
  const links = new Map<unknown, { edge: Entry; origin: unknown }>();
  let frontier = visited;
  for (let step = 0; step < depth; step++) {
    const next = new Set<unknown>();
    for (const edge of adjacent(snapshot, frontier, direction)) {
      const { id: edgeId, fromId, toId } = edge.fields;
      const origin = frontier.has(fromId) ? fromId : toId;
      if (links.has(edgeId)) continue;
      links.set(edgeId, { edge, origin });
      const target = origin === fromId ? toId : fromId;
      if (!visited.has(target)) next.add(target);
    }
    for (const target of next) visited.add(target);
    frontier = next;
  }
  return links;
}

function traversal(
  snapshot: Snapshot,
  id: unknown,
  depth: number,
  direction: Direction,
  includeEvidence: boolean,
  limit: number,
) {
  const links = walk(snapshot, id, depth, direction);
  const shown = [...links.values()].slice(0, limit);
  const nodeIds = new Set([id]);
  for (const { edge } of shown) {
    nodeIds.add(edge.fields.fromId);
    nodeIds.add(edge.fields.toId);
  }
  return {
    ...pageInfo(links.size, shown.length),
    nodes: [...snapshot.nodes.values()].filter((node) => nodeIds.has(node.fields.id)).map(summary),
    edges: shown.map(({ edge, origin }) => projectEdge(snapshot, edge, origin, includeEvidence)),
  };
}

function previewText(value: string) {
  return value.length > 256 ? value.slice(0, 255) + "…" : value;
}

function boundedFields(data: Readonly<Record<string, unknown>>) {
  let remaining = 1024;
  let truncated = false;
  const entries: [string, unknown][] = [];
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    const preview = typeof value === "string" ? previewText(value) : value;
    const size = JSON.stringify(key).length + JSON.stringify(preview).length + 2;
    if (size > remaining) {
      truncated = true;
      continue;
    }
    remaining -= size;
    entries.push([key, preview]);
    if (preview !== value) truncated = true;
  }
  return { values: Object.fromEntries(entries), truncated };
}

function previewFields(data: Readonly<Record<string, unknown>>) {
  const { fields: nested, ...outer } = data;
  const customFields = record(nested);
  if (nested !== customFields) {
    const top = boundedFields(data);
    return { fields: top.values, ...(top.truncated ? { fieldsTruncated: true } : {}) };
  }
  const top = boundedFields(outer);
  const custom = boundedFields(customFields);
  return {
    fields: { ...top.values, fields: custom.values },
    ...(top.truncated || custom.truncated ? { fieldsTruncated: true } : {}),
  };
}

function edgeSection(
  snapshot: Snapshot,
  id: unknown,
  input: { include: Section[] },
  name: "edges" | "backlinks",
  limit: number,
) {
  if (!input.include.includes(name)) return {};
  const edges = adjacent(snapshot, new Set([id]), name === "edges" ? "out" : "in");
  const items = edges
    .slice(0, limit)
    .map((edge) => projectEdge(snapshot, edge, id, input.include.includes("evidence")));
  const { total, hasMore } = pageInfo(edges.length, items.length);
  return { [name]: items, [`${name}Total`]: total, [`${name}HasMore`]: hasMore };
}

export function showNode(
  snapshot: Snapshot,
  input: { id: string; include: Section[]; depth?: number | undefined; direction: Direction; limit?: number },
) {
  const node = findNode(snapshot, input.id);
  if (!node) return { status: "unknown" } as const;
  const id = node.fields.id;
  const limit = input.limit ?? DEFAULT_SHOW_LIMIT;
  const includeEvidence = input.include.includes("evidence");
  return {
    ...summary(node),
    status: "found" as const,
    ...(input.include.includes("fields") ? previewFields(withoutEvidence(node.fields)) : {}),
    ...edgeSection(snapshot, id, input, "edges", limit),
    ...edgeSection(snapshot, id, input, "backlinks", limit),
    ...(includeEvidence ? { evidence: node.evidence } : {}),
    ...(input.depth === undefined
      ? {}
      : { traversal: traversal(snapshot, id, input.depth, input.direction, includeEvidence, limit) }),
  };
}

function textField(fields: Readonly<Record<string, unknown>>, requested?: string) {
  const nested = record(fields.fields);
  const value = (key: string) => (Object.hasOwn(fields, key) ? fields[key] : nested[key]);
  const field =
    requested ?? ["text", "content", "body", "code", "description"].find((key) => typeof value(key) === "string");
  return field === undefined ? {} : { field, value: value(field) };
}

export function readText(
  snapshot: Snapshot,
  input: { id: string; field?: string | undefined; lineStart: number; lineEnd?: number | undefined },
) {
  const node = findNode(snapshot, input.id);
  if (!node) return { status: "unknown" };
  const { field, value } = textField(node.fields, input.field);
  if (typeof value !== "string") return { status: "unknown", evidence: node.evidence };
  const lines = value.split(/\r?\n/);
  const selected = lines.slice(input.lineStart - 1, input.lineEnd);
  return {
    status: "found",
    id: node.fields.id,
    field,
    lineStart: input.lineStart,
    lineEnd: selected.length ? input.lineStart + selected.length - 1 : null,
    totalLines: lines.length,
    text: selected.join("\n"),
    evidence: node.evidence,
  };
}
