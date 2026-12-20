import type { OperationSpec } from "@madarch/contract-operations";
import { pickProv, preservesDet, sameProps } from "./meta.ts";
import * as S from "./schemas.ts";
import * as T from "./store.ts";
const edgeId = (rel: T.RelationType, f: string, t: string) => `${rel}:${f}:${t}`;
const matchesDir = (e: T.RelationEdge, id: string, d: S.Direction) =>
  d === "out" ? e.fromId === id : d === "in" ? e.toId === id : e.fromId === id || e.toId === id;
export function filterRelations<T extends T.EntityBase>(
  snapshot: T.EntitySnapshot<T>,
  input: S.RelationListInput,
): readonly T.RelationEdge[] {
  return [...snapshot.edges.values()]
    .filter((edge) => {
      if (!input.includeInactive && !edge.active) return false;
      if (input.relationType !== undefined && edge.relationType !== input.relationType) return false;
      return input.entityId === undefined || matchesDir(edge, input.entityId, input.direction);
    })
    .sort((a, b) => a.relationType.localeCompare(b.relationType) || a.id.localeCompare(b.id));
}
const makeEdge = (prior: T.RelationEdge | undefined, i: S.LinkInput, actor: string, now: string): T.RelationEdge => {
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
const isSameEdge = (prior: T.RelationEdge | undefined, input: S.LinkInput): boolean => {
  if (!prior?.active) return false;
  const prov = pickProv(input as unknown as Record<string, unknown>);
  const next = { ...prov, note: input.note ?? prior.note };
  return sameProps(prior as unknown as Record<string, unknown>, next, ["note", ...Object.keys(prov)]);
};
function linkOp(rt: T.EntityRuntime, prefix: string, entityType: string, writePerm: string): OperationSpec {
  return {
    name: `${prefix}.relation.link`,
    description: "Create or reactivate a typed relation between two existing graph entities",
    permission: writePerm,
    inputSchema: S.linkSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as S.LinkInput;
      if (input.fromId === input.toId) throw new Error("Self-relations are not allowed");
      const id = edgeId(input.relationType, input.fromId, input.toId);
      const { scope, signal, snapshot } = await T.loadByIds(rt, ctx, entityType, [
        `node:${input.fromId}`,
        `node:${input.toId}`,
        `edge:${id}`,
      ]);
      if (!snapshot.nodeIds.has(input.fromId) || !snapshot.nodeIds.has(input.toId)) {
        throw new Error("Both relation endpoints must exist");
      }
      const prior = snapshot.edges.get(id);
      if (preservesDet(prior, input as unknown as Record<string, unknown>) || isSameEdge(prior, input))
        return T.settle("committed", { relation: prior, unchanged: true });
      const relation = makeEdge(prior, input, ctx.principal.id, rt.now());
      const res = await T.safeApply(rt.backend, scope, input.requestId, [{ kind: "edge", value: relation }], signal);
      return T.settle(res.outcome, { relation });
    },
  };
}
function unlinkOp(rt: T.EntityRuntime, prefix: string, entityType: string, writePerm: string): OperationSpec {
  return {
    name: `${prefix}.relation.unlink`,
    description: "Retract an active typed relation while preserving provenance history",
    permission: writePerm,
    inputSchema: S.unlinkSchema,
    mode: "write",
    handler: async (raw, ctx) => {
      const input = raw as S.UnlinkInput;
      const id = edgeId(input.relationType, input.fromId, input.toId);
      const { scope, signal, snapshot } = await T.loadByIds(rt, ctx, entityType, [`edge:${id}`]);
      const existing = snapshot.edges.get(id);
      if (!existing || !existing.active) throw new Error(`Active relation not found: ${id}`);
      const relation: T.RelationEdge = Object.freeze({
        ...existing,
        active: false,
        version: existing.version + 1,
        updatedAt: rt.now(),
        updatedBy: ctx.principal.id,
      });
      const res = await T.safeApply(rt.backend, scope, input.requestId, [{ kind: "edge", value: relation }], signal);
      return T.settle(res.outcome, { relation });
    },
  };
}
export function relationOps(
  rt: T.EntityRuntime,
  prefix: string,
  entityType: string,
  readPerm: string,
  writePerm: string,
): OperationSpec[] {
  const listOp: OperationSpec = {
    name: `${prefix}.relation.list`,
    description: "List graph relations filtered by entity, type, or direction",
    permission: readPerm,
    inputSchema: S.listRelationsSchema,
    mode: "read",
    handler: async (raw, ctx) => {
      const items = filterRelations((await T.loadSnapshot(rt, ctx, entityType)).snapshot, raw as S.RelationListInput);
      return { items, total: items.length };
    },
  };
  return [listOp, linkOp(rt, prefix, entityType, writePerm), unlinkOp(rt, prefix, entityType, writePerm)];
}
export function countActiveRelations<T extends T.EntityBase>(sn: T.EntitySnapshot<T>): Record<T.RelationType, number> {
  const counts = Object.fromEntries(T.RELATION_TYPES.map((k) => [k, 0])) as Record<T.RelationType, number>;
  for (const e of sn.edges.values())
    if (e.active && (sn.entities.has(e.fromId) || sn.entities.has(e.toId))) counts[e.relationType] += 1;
  return counts;
}
