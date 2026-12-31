import type { GraphRow, GraphValue } from "@madarch/contract-graph";
import { findNode, record, summary, withoutEvidence, type Entry, type Snapshot } from "./snapshot.ts";

export function schemaFor(snapshot: Snapshot) {
  const types = new Map<string, { count: number; fields: Set<string>; kinds: Set<GraphValue> }>();
  for (const node of snapshot.nodes.values()) {
    const { type } = summary(node);
    const entry = types.get(type) ?? { count: 0, fields: new Set<string>(), kinds: new Set<GraphValue>() };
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

export function adjacent(snapshot: Snapshot, ids: Set<GraphValue | undefined>, direction: Direction) {
  return [...snapshot.edges.values()].filter(
    ({ fields }) => (direction !== "in" && ids.has(fields.fromId)) || (direction !== "out" && ids.has(fields.toId)),
  );
}

export function projectEdge(snapshot: Snapshot, edge: Entry, origin: GraphValue | undefined, includeEvidence: boolean) {
  const { id, fromId, toId, relationType, note } = edge.fields;
  const target = fromId === origin ? toId : fromId;
  const neighbor = typeof target === "string" ? snapshot.nodes.get(target) : undefined;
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

function walk(snapshot: Snapshot, id: string, depth: number, direction: Direction) {
  const visited = new Set<GraphValue | undefined>([id]);
  const links = new Map<GraphValue | undefined, { edge: Entry; origin: GraphValue | undefined }>();
  let frontier = visited;
  for (let step = 0; step < depth; step++) {
    const next = new Set<GraphValue | undefined>();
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
  id: string,
  depth: number,
  direction: Direction,
  includeEvidence: boolean,
  limit: number,
) {
  const links = walk(snapshot, id, depth, direction);
  const shown = [...links.values()].slice(0, limit);
  const nodeIds = new Set<GraphValue | undefined>([id]);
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

function boundedFields(data: GraphRow) {
  let remaining = 1024;
  let truncated = false;
  const entries: [string, GraphValue][] = [];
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

function previewFields(data: GraphRow) {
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
  id: string,
  input: { include: Section[] },
  name: "edges" | "backlinks",
  limit: number,
) {
  if (!input.include.includes(name)) return {};
  const edges = adjacent(snapshot, new Set<GraphValue | undefined>([id]), name === "edges" ? "out" : "in");
  const items = edges
    .slice(0, limit)
    .map((edge) => projectEdge(snapshot, edge, id, input.include.includes("evidence")));
  const { total, hasMore } = pageInfo(edges.length, items.length);
  return name === "edges"
    ? { edges: items, edgesTotal: total, edgesHasMore: hasMore }
    : { backlinks: items, backlinksTotal: total, backlinksHasMore: hasMore };
}

export function showNode(
  snapshot: Snapshot,
  input: { id: string; include: Section[]; depth?: number | undefined; direction: Direction; limit?: number },
  fullFields = false,
) {
  const node = findNode(snapshot, input.id);
  if (!node) return { status: "unknown" as const } as const;
  const id = node.fields.id;
  const limit = input.limit ?? DEFAULT_SHOW_LIMIT;
  const includeEvidence = input.include.includes("evidence");
  return {
    ...summary(node),
    status: "found" as const,
    ...(input.include.includes("fields")
      ? fullFields
        ? { fields: withoutEvidence(node.fields) }
        : previewFields(withoutEvidence(node.fields))
      : {}),
    ...edgeSection(snapshot, id, input, "edges", limit),
    ...edgeSection(snapshot, id, input, "backlinks", limit),
    ...(includeEvidence ? { evidence: node.evidence } : {}),
    ...(input.depth === undefined
      ? {}
      : { traversal: traversal(snapshot, id, input.depth, input.direction, includeEvidence, limit) }),
  };
}

function textField(fields: GraphRow, requested?: string) {
  const nested = record(fields.fields);
  const value = (key: string) => (Object.hasOwn(fields, key) ? fields[key] : nested[key]);
  const field =
    requested ?? ["text", "content", "body", "code", "description"].find((key) => typeof value(key) === "string");
  return field === undefined ? {} : { field, value: value(field) };
}

const MAX_TEXT_BYTES = 256 * 1024;
const DEFAULT_LINES = 100;

type TextInput = {
  id: string;
  field?: string | undefined;
  lineStart: number;
  lineEnd?: number | undefined;
  columnStart?: number | undefined;
};

type Continuation = { lineStart: number; columnStart?: number };
type TextPage = { chunks: string[]; bytes: number; lineEnd: number | null; continuation?: Continuation };

const byteWidth = (cp: number) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);
function boundedEnd(value: string, start: number, end: number, budget: number) {
  let offset = start;
  let bytes = 0;
  while (offset < end) {
    const width = byteWidth(value.codePointAt(offset) ?? 0);
    if (bytes + width > budget) break;
    bytes += width;
    offset += width === 4 ? 2 : 1;
  }
  return { offset, bytes };
}

function appendLine(page: TextPage, value: string, line: number, start: number, end: number, column: number) {
  const separator = page.chunks.length ? 1 : 0;
  if (page.bytes + separator > MAX_TEXT_BYTES) return { lineStart: line };
  const from = Math.min(end, start + column - 1);
  const { offset, bytes } = boundedEnd(value, from, end, MAX_TEXT_BYTES - page.bytes - separator);
  if (offset > from || offset === end) {
    page.chunks.push(value.slice(from, offset));
    page.lineEnd = line;
    page.bytes += separator + bytes;
  }
  return offset < end ? { lineStart: line, columnStart: offset - start + 1 } : undefined;
}

function lineEndOffset(value: string, start: number, newline: number) {
  if (newline < 0) return value.length;
  return newline > start && value[newline - 1] === "\r" ? newline - 1 : newline;
}

function appendSelectedLine(
  page: TextPage,
  value: string,
  line: number,
  start: number,
  newline: number,
  input: TextInput,
) {
  const end = input.lineEnd ?? input.lineStart + DEFAULT_LINES - 1;
  if (line > end) return { lineStart: line };
  const column = line === input.lineStart ? (input.columnStart ?? 1) : 1;
  return appendLine(page, value, line, start, lineEndOffset(value, start, newline), column);
}
function pageResult({ continuation, lineEnd, chunks }: TextPage, totalLines: number) {
  return {
    lineEnd,
    totalLines,
    text: chunks.join("\n"),
    truncated: continuation !== undefined,
    ...(continuation && { continuation }),
  };
}

function textPage(value: string, input: TextInput) {
  let start = 0;
  let totalLines = 0;
  const page: TextPage = { chunks: [], bytes: 0, lineEnd: null };
  while (start <= value.length) {
    const newline = value.indexOf("\n", start);
    const line = ++totalLines;
    if (!page.continuation && line >= input.lineStart) {
      const next = appendSelectedLine(page, value, line, start, newline, input);
      if (next) page.continuation = next;
    }
    if (newline < 0) break;
    start = newline + 1;
  }
  return pageResult(page, totalLines);
}

export function readText(snapshot: Snapshot, input: TextInput) {
  const node = findNode(snapshot, input.id);
  if (!node) return { status: "unknown" as const };
  const { field, value } = textField(node.fields, input.field);
  if (typeof value !== "string") return { status: "unknown" as const, evidence: node.evidence };
  return {
    status: "found" as const,
    id: node.fields.id,
    field,
    lineStart: input.lineStart,
    ...textPage(value, input),
    evidence: node.evidence,
  };
}
