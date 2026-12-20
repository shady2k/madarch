import type { OperationSpec } from "@madarch/contract-operations";
import { pickProv } from "./meta.ts";
import {
  linkSchema,
  listRelationsSchema,
  unlinkSchema,
  type Direction,
  type LinkInput,
  type RelationListInput,
  type UnlinkInput,
} from "./schemas.ts";
import {
  RELATION_TYPES,
  loadSnapshot,
  safeApply,
  settle,
  type EntityBase,
  type EntityRuntime,
  type EntitySnapshot,
  type RelationEdge,
  type RelationType,
} from "./store.ts";
function edgeId(relationType: RelationType, fromId: string, toId: string): string {
  return `${relationType}:${fromId}:${toId}`;
}
function matchesDirection(edge: RelationEdge, entityId: string, direction: Direction): boolean {
  if (direction === "out") return edge.fromId === entityId;
  if (direction === "in") return edge.toId === entityId;
  return edge.fromId === entityId || edge.toId === entityId;
}
export function filterRelations<T extends EntityBase>(
  snapshot: EntitySnapshot<T>,
  input: RelationListInput,
): readonly RelationEdge[] {
  return [...snapshot.edges.values()]
    .filter((edge) => {
      if (!input.includeInactive && !edge.active) return false;
      if (input.relationType !== undefined && edge.relationType !== input.relationType) return false;
      return input.entityId === undefined || matchesDirection(edge, input.entityId, input.direction);
    })
    .sort((a, b) => a.relationType.localeCompare(b.relationType) || a.id.localeCompare(b.id));
}
function makeEdge(prior: RelationEdge | undefined, input: LinkInput, actor: string, now: string): RelationEdge {
  const note = input.note ?? prior?.note;
  return Object.freeze({
    id: edgeId(input.relationType, input.fromId, input.toId),
    relationType: input.relationType,
    fromId: input.fromId,
    toId: input.toId,
    ...(note !== undefined ? { note } : {}),
    ...pickProv(input as unknown as Record<string, unknown>),
    active: true,
    version: prior ? prior.version + 1 : 1,
    createdAt: prior ? prior.createdAt : now,
    updatedAt: now,
    updatedBy: actor,
  });
}
function linkOp(rt: EntityRuntime, prefix: string, entityType: string, writePerm: string): OperationSpec {
  return {
    name: `${prefix}.relation.link`,
    description: "Create or reactivate a typed relation between two existing graph entities",
    permission: writePerm,
    inputSchema: linkSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as LinkInput;
      if (input.fromId === input.toId) throw new Error("Self-relations are not allowed");
      const { scope, signal, snapshot } = await loadSnapshot(rt, ctx, entityType);
      if (!snapshot.nodeIds.has(input.fromId) || !snapshot.nodeIds.has(input.toId)) {
        throw new Error("Both relation endpoints must exist");
      }
      const id = edgeId(input.relationType, input.fromId, input.toId);
      const previous = snapshot.edges.get(id);
      const provenance = pickProv(input as unknown as Record<string, unknown>);
      if (previous?.active && provenance["fillMode"] === "agent")
        return settle("committed", { relation: previous, unchanged: true });
      const relation = makeEdge(previous, input, ctx.principal.id, rt.now());
      const res = await safeApply(rt.backend, scope, input.requestId, [{ kind: "edge", value: relation }], signal);
      return settle(res.outcome, { relation });
    },
  };
}
function unlinkOp(rt: EntityRuntime, prefix: string, entityType: string, writePerm: string): OperationSpec {
  return {
    name: `${prefix}.relation.unlink`,
    description: "Retract an active typed relation while preserving provenance history",
    permission: writePerm,
    inputSchema: unlinkSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as UnlinkInput;
      const { scope, signal, snapshot } = await loadSnapshot(rt, ctx, entityType);
      const id = edgeId(input.relationType, input.fromId, input.toId);
      const existing = snapshot.edges.get(id);
      if (!existing || !existing.active) throw new Error(`Active relation not found: ${id}`);
      const relation: RelationEdge = Object.freeze({
        ...existing,
        active: false,
        version: existing.version + 1,
        updatedAt: rt.now(),
        updatedBy: ctx.principal.id,
      });
      const res = await safeApply(rt.backend, scope, input.requestId, [{ kind: "edge", value: relation }], signal);
      return settle(res.outcome, { relation });
    },
  };
}
export function relationOps(
  rt: EntityRuntime,
  prefix: string,
  entityType: string,
  readPerm: string,
  writePerm: string,
): OperationSpec[] {
  const listOp: OperationSpec = {
    name: `${prefix}.relation.list`,
    description: "List graph relations filtered by entity, type, or direction",
    permission: readPerm,
    inputSchema: listRelationsSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const items = filterRelations((await loadSnapshot(rt, ctx, entityType)).snapshot, raw as RelationListInput);
      return { items, total: items.length };
    },
  };
  return [listOp, linkOp(rt, prefix, entityType, writePerm), unlinkOp(rt, prefix, entityType, writePerm)];
}
export function countActiveRelations<T extends EntityBase>(snapshot: EntitySnapshot<T>): Record<RelationType, number> {
  const counts = Object.fromEntries([...RELATION_TYPES, "container.contains-component"].map((k) => [k, 0])) as Record<
    RelationType,
    number
  >;
  for (const edge of snapshot.edges.values()) {
    if (edge.active && (snapshot.entities.has(edge.fromId) || snapshot.entities.has(edge.toId))) {
      counts[edge.relationType] += 1;
    }
  }
  return counts;
}
