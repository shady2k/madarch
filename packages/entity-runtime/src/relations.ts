import type { Edge, RecordData, Snapshot } from "./graph.ts";
import { edgeId } from "./identity.ts";
import { string, type EntitySchema } from "./schema.ts";

const endpoints: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> = {
  "code.module-folder": [["module"], ["directory"]],
  "code.contains": [
    ["repository", "directory"],
    ["directory", "file", "gitlink"],
  ],
  "code.symbol-file": [["symbol"], ["file"]],
  "code.reads-table": [["symbol"], ["table"]],
  "code.writes-table": [["file", "symbol"], ["table"]],
};

const keyRelations = new Set([
  "code.file-repository",
  "code.table-database",
  "container.contains-component",
  "code.symbol-file",
  "code.directory-repository",
  "code.database-repository",
]);

export function touching(snapshot: Snapshot, id: string, side: "fromId" | "toId"): Edge[] {
  return [...snapshot.edges.values()].filter((edge) => edge.active && edge[side] === id);
}

function matchesRule(schema: EntitySchema, side: "in" | "out", type: string, kind: string): boolean {
  return kind === schema.prefix && schema.relations[side].includes(type);
}

function validateLink(schema: EntitySchema, snapshot: Snapshot, type: string, from: string, to: string): void {
  const fromKind = snapshot.nodes.get(from)?.entityType;
  const toKind = snapshot.nodes.get(to)?.entityType;
  if (!fromKind || !toKind || from === to) throw new Error("Invalid relation endpoints");
  if (!matchesRule(schema, "out", type, fromKind) && !matchesRule(schema, "in", type, toKind)) {
    throw new Error("Relation not permitted by entity schema");
  }
  validateDirection(type, fromKind, toKind);
}

function validateDirection(type: string, from: string, to: string): void {
  const rule = Object.hasOwn(endpoints, type) ? endpoints[type] : undefined;
  if (rule && (!rule[0].includes(from) || !rule[1].includes(to))) {
    throw new Error("Invalid relation direction or endpoint type");
  }
}

function relationInput(schema: EntitySchema, input: RecordData) {
  const relationType = string(input["relationType"]);
  if (keyRelations.has(relationType) || schema.keyEdge?.relationType === relationType) {
    throw new Error("Key relations are set at creation");
  }
  return { relationType, fromId: string(input["fromId"]), toId: string(input["toId"]) };
}

function findEdge(snapshot: Snapshot, input: Pick<Edge, "relationType" | "fromId" | "toId">): Edge | undefined {
  return [...snapshot.edges.values()].find(
    (edge) => edge.relationType === input.relationType && edge.fromId === input.fromId && edge.toId === input.toId,
  );
}

function relationEvidence(input: unknown, previous: Edge | undefined): unknown {
  return input === undefined ? (previous?.["evidence"] ?? null) : string(input);
}

function relationHistory(previous: Edge | undefined, now: string) {
  return { createdAt: previous?.["createdAt"] ?? now, version: Number(previous?.["version"] ?? 0) + 1 };
}

export async function changeRelation(
  schema: EntitySchema,
  snapshot: Snapshot,
  input: RecordData,
  metadata: { readonly updatedAt: string; readonly updatedBy: string },
  active: boolean,
): Promise<Edge> {
  const link = relationInput(schema, input);
  validateLink(schema, snapshot, link.relationType, link.fromId, link.toId);
  const previous = findEdge(snapshot, link);
  if (!active && !previous?.active) throw new Error("Active relation not found");
  const id = previous?.id ?? (await edgeId(link.relationType, link.fromId, link.toId));
  return {
    ...previous,
    ...metadata,
    ...link,
    id,
    active,
    evidence: relationEvidence(input["evidence"], previous),
    ...relationHistory(previous, metadata.updatedAt),
  };
}
