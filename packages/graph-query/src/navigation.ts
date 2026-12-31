import type { BatchInput, BatchResult } from "@madarch/contract-graph/operations";
import { adjacent, projectEdge, type Direction } from "./inspect.ts";
import { findNode, record, summary, withoutEvidence, type Entry, type Snapshot } from "./snapshot.ts";

export interface NeighborsInput {
  id: string;
  direction?: Direction;
  relationTypes?: string[];
  nodeTypes?: string[];
  evidence?: boolean;
  limit?: number;
  cursor?: string;
}

function matchesFilter(selected: ReadonlySet<string>, value: Entry["fields"][string]): boolean {
  return selected.size === 0 || (typeof value === "string" && selected.has(value));
}

export function neighborEdges(snapshot: Snapshot, input: NeighborsInput) {
  const node = findNode(snapshot, input.id);
  if (!node) return undefined;
  const id = node.fields.id;
  const relations = new Set(input.relationTypes);
  const types = new Set(input.nodeTypes);
  return adjacent(snapshot, new Set([id]), input.direction ?? "both").flatMap((edge) => {
    const { fromId, toId, relationType } = edge.fields;
    if (!matchesFilter(relations, relationType)) return [];
    const targetId = fromId === id ? toId : fromId;
    const target = typeof targetId === "string" ? snapshot.nodes.get(targetId) : undefined;
    if (!target) return [];
    const { id: neighborId, type, title } = summary(target);
    if (!matchesFilter(types, type)) return [];
    return [{ ...projectEdge(snapshot, edge, id, input.evidence ?? false), neighbor: { id: neighborId, type, title } }];
  });
}

function repoPath(value: string): string {
  return value.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
}

export function pathMatches(prefix: string | undefined, ...paths: Entry["fields"][string][]): boolean {
  if (prefix === undefined) return true;
  const root = repoPath(prefix);
  if (!root) return false;
  return paths.some((path) => {
    if (typeof path !== "string") return false;
    const value = repoPath(path);
    return value === root || value.startsWith(root + "/");
  });
}

const BYTE_BUDGET = 64 * 1024;
const encoder = new TextEncoder();
const byteSize = (value: object) => encoder.encode(JSON.stringify(value)).byteLength;

function card(snapshot: Snapshot, id: string, fields: BatchInput["fields"]): BatchResult["items"][number] {
  const node = findNode(snapshot, id);
  if (!node) return { id, status: "unknown", node: null };
  const data = { ...withoutEvidence(record(node.fields.fields)), ...withoutEvidence(node.fields) };
  const selected = fields?.filter((field) => Object.hasOwn(data, field));
  return {
    id,
    status: "found",
    node: {
      ...summary(node),
      ...(selected ? { fields: Object.fromEntries(selected.map((field) => [field, data[field]])) } : {}),
    },
  };
}

export function batchGet(snapshot: Snapshot, input: BatchInput, freshness: BatchResult["freshness"]): BatchResult {
  const items: BatchResult["items"] = [];
  const total = input.ids.length;
  let bytes = byteSize({ items: [], processed: total, total, hasMore: false, freshness });
  for (const id of input.ids) {
    const value = card(snapshot, id, input.fields);
    const separator = Number(items.length > 0);
    const size = byteSize(value) + separator;
    if (bytes + size > BYTE_BUDGET) {
      if (items.length) break;
      // An oversized card must not stall a client resuming at processed.
      items.push({ status: "too_large", node: null });
      break;
    }
    bytes += size;
    items.push(value);
  }
  return { items, processed: items.length, total, hasMore: items.length < total, freshness };
}
