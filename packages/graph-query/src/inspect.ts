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
  if (!node) return { status: "unknown" };
  const { field, value } = textField(node.fields, input.field);
  if (typeof value !== "string") return { status: "unknown", evidence: node.evidence };
  return {
    status: "found",
    id: node.fields.id,
    field,
    lineStart: input.lineStart,
    ...textPage(value, input),
    evidence: node.evidence,
  };
}
