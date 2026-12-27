import { findNode, record, summary, withoutEvidence, type Snapshot } from "./snapshot.ts";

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

type Direction = "in" | "out" | "both";
type Section = "fields" | "edges" | "backlinks" | "evidence";

function adjacent(snapshot: Snapshot, ids: Set<unknown>, direction: Direction) {
  return [...snapshot.edges.values()].filter(
    ({ fields }) => (direction !== "in" && ids.has(fields.fromId)) || (direction !== "out" && ids.has(fields.toId)),
  );
}

function traversal(snapshot: Snapshot, id: unknown, depth: number, direction: Direction, includeEvidence: boolean) {
  const visited = new Set([id]);
  const links = new Map<unknown, unknown>();
  let frontier = visited;
  for (let step = 0; step < depth && frontier.size; step++) {
    const next = new Set<unknown>();
    for (const { fields, evidence } of adjacent(snapshot, frontier, direction)) {
      links.set(fields.id, includeEvidence ? { ...fields, evidence } : withoutEvidence(fields));
      const target = frontier.has(fields.fromId) ? fields.toId : fields.fromId;
      if (!visited.has(target)) next.add(target);
    }
    for (const target of next) visited.add(target);
    frontier = next;
  }
  return {
    nodes: [...snapshot.nodes.values()].filter((node) => visited.has(node.fields.id)).map(summary),
    edges: [...links.values()],
  };
}

export function showNode(
  snapshot: Snapshot,
  input: { id: string; include: Section[]; depth?: number | undefined; direction: Direction },
) {
  const node = findNode(snapshot, input.id);
  if (!node) return { status: "unknown" };
  const id = node.fields.id;
  const edges = (direction: Direction) =>
    adjacent(snapshot, new Set([id]), direction).map(({ fields, evidence }) => ({
      ...withoutEvidence(fields),
      ...(input.include.includes("evidence") ? { evidence } : {}),
    }));
  return {
    ...summary(node),
    status: "found",
    ...(input.include.includes("fields") ? { fields: withoutEvidence(node.fields) } : {}),
    ...(input.include.includes("edges") ? { edges: edges("out") } : {}),
    ...(input.include.includes("backlinks") ? { backlinks: edges("in") } : {}),
    ...(input.include.includes("evidence") ? { evidence: node.evidence } : {}),
    ...(input.depth === undefined
      ? {}
      : { traversal: traversal(snapshot, id, input.depth, input.direction, input.include.includes("evidence")) }),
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
  const text = selected.join("\n");
  const bytes = new TextEncoder().encode(text);
  const truncated = bytes.length > 256 * 1024;
  const output = truncated ? new TextDecoder().decode(bytes.slice(0, 256 * 1024)) : text;
  const outputLines = output.split(/\r?\n/);
  return {
    status: "found",
    id: node.fields.id,
    field,
    lineStart: input.lineStart,
    lineEnd: outputLines.length ? input.lineStart + outputLines.length - 1 : null,
    totalLines: lines.length,
    text: output,
    truncated,
    ...(truncated ? { continuation: { lineStart: input.lineStart + outputLines.length } } : {}),
    evidence: node.evidence,
  };
}
