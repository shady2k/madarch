import type { OperationSpec } from "@madarch/contract-operations";
import { pickProv, sameProps } from "./meta.ts";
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
  loadByIds,
  loadSnapshot,
  safeApply,
  settle,
  type EntityBase,
  type EntityRuntime,
  type EntitySnapshot,
  type RelationEdge,
  type RelationType,
} from "./store.ts";
const edgeId = (rel: RelationType, f: string, t: string) => `${rel}:${f}:${t}`;
const matchesDir = (e: RelationEdge, id: string, d: Direction) =>
  d === "out" ? e.fromId === id : d === "in" ? e.toId === id : e.fromId === id || e.toId === id;
export function filterRelations<T extends EntityBase>(
  snapshot: EntitySnapshot<T>,
  input: RelationListInput,
): readonly RelationEdge[] {
  return [...snapshot.edges.values()]
    .filter((edge) => {
      if (!input.includeInactive && !edge.active) return false;
      if (input.relationType !== undefined && edge.relationType !== input.relationType) return false;
      return input.entityId === undefined || matchesDir(edge, input.entityId, input.direction);
    })
    .sort((a, b) => a.relationType.localeCompare(b.relationType) || a.id.localeCompare(b.id));
}
const makeEdge = (prior: RelationEdge | undefined, i: LinkInput, actor: string, now: string): RelationEdge => {
  const n = i.note ?? prior?.note;
  return Object.freeze({
    id: edgeId(i.relationType, i.fromId, i.toId),
    relationType: i.relationType,
    fromId: i.fromId,
    toId: i.toId,
    ...(n !== undefined ? { note: n } : {}),
    ...pickProv(i as unknown as Record<string, unknown>),
    active: true,
    version: prior ? prior.version + 1 : 1,
    createdAt: prior ? prior.createdAt : now,
    updatedAt: now,
    updatedBy: actor,
  });
};
const isSameEdge = (prior: RelationEdge | undefined, input: LinkInput): boolean => {
  if (!prior?.active) return false;
  const prov = pickProv(input as unknown as Record<string, unknown>);
  const next = { ...prov, note: input.note ?? prior.note };
  return sameProps(prior as unknown as Record<string, unknown>, next, ["note", ...Object.keys(prov)]);
};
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
      const id = edgeId(input.relationType, input.fromId, input.toId);
      const { scope, signal, snapshot } = await loadByIds(rt, ctx, entityType, [
        `node:${input.fromId}`,
        `node:${input.toId}`,
        `edge:${id}`,
      ]);
      if (!snapshot.nodeIds.has(input.fromId) || !snapshot.nodeIds.has(input.toId)) {
        throw new Error("Both relation endpoints must exist");
      }
      const prior = snapshot.edges.get(id);
      if (isSameEdge(prior, input)) return settle("committed", { relation: prior, unchanged: true });
      const relation = makeEdge(prior, input, ctx.principal.id, rt.now());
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
      const id = edgeId(input.relationType, input.fromId, input.toId);
      const { scope, signal, snapshot } = await loadByIds(rt, ctx, entityType, [`edge:${id}`]);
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
export function countActiveRelations<T extends EntityBase>(sn: EntitySnapshot<T>): Record<RelationType, number> {
  const counts = Object.fromEntries(RELATION_TYPES.map((k) => [k, 0])) as Record<RelationType, number>;
  for (const e of sn.edges.values())
    if (e.active && (sn.entities.has(e.fromId) || sn.entities.has(e.toId))) counts[e.relationType] += 1;
  return counts;
}
