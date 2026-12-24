import { readByIds, readSnapshot, type Access, type Edge, type RecordData, type Runtime } from "./graph.ts";
import { edgeId, requiredEdgeId } from "./identity.ts";
import { checkId } from "./relations.ts";
import { sameProps, type EntitySchema } from "./schema.ts";

type Meta = { updatedAt: string; updatedBy: string };

function parseTargets(input: RecordData, rules: NonNullable<EntitySchema["relations"]["required"]>) {
  for (const type of Object.keys(input)) {
    if (!Object.hasOwn(rules, type)) throw new Error(`Unknown required relation: ${type}`);
  }
  return Object.entries(rules).flatMap(([type, rule]) => {
    const raw = input[type];
    if (raw === undefined) throw new Error(`Missing required relation: ${type}`);
    if (!Array.isArray(raw) || raw.length !== rule.count) throw new Error(`Expected ${rule.count} target(s) for ${type}`);
    const ids = Array.from(raw, checkId);
    if (new Set(ids).size !== ids.length) throw new Error(`Duplicate targets for ${type}`);
    return ids.map((toId, slot) => ({ type, rule, toId, slot }));
  });
}

export async function requiredChanges(
  rt: Runtime, a: Access, schema: EntitySchema, input: RecordData, fromId: string,
  owner: string | undefined, meta: Meta, provenance: RecordData,
) {
  const rules = schema.relations.required ?? {};
  const targets = parseTargets(input, rules);
  const planned = await Promise.all(targets.map(async (target) => ({
    ...target,
    id: await requiredEdgeId(target.type, fromId, target.slot),
    membership: owner && target.rule.targetOwnerRelation
      ? await edgeId(target.rule.targetOwnerRelation, target.toId, owner)
      : undefined,
  })));
  const ids = planned.flatMap(({ toId, membership }) => [`node:${toId}`, ...(membership ? [`edge:${membership}`] : [])]);
  const { nodes, edges } = await readByIds(rt.graph, a.scope, ids, a.signal);
  for (const { type, toId, rule, membership } of planned) {
    if (fromId === toId || nodes.get(toId)?.entityType !== rule.target)
      throw new Error(`Expected a ${rule.target} target for ${type}`);
    const link = membership ? edges.get(membership) : undefined;
    if (rule.targetOwnerRelation && !(link?.active && link.fromId === toId && link.toId === owner &&
        link.relationType === rule.targetOwnerRelation))
      throw new Error(`Target for ${type} must belong to the same owner`);
  }
  const current = await readSnapshot(rt.graph, a.scope, a.signal, rt.maxPages, {
    edgeEndpointId: fromId,
    limit: rt.pageSize ?? 200,
  });
  const slots = new Set(planned.map(({ id }) => id));
  const legacy = [...current.edges.values()].filter((edge) =>
    edge.active && edge.fromId === fromId && Object.hasOwn(rules, edge.relationType) && !slots.has(edge.id));
  const next = planned.map(({ id, type, toId }): Edge => {
    const prev = current.edges.get(id);
    const matching = prev?.toId === toId ? prev : legacy.find((e) => e.relationType === type && e.toId === toId);
    return {
      ...matching, ...provenance, ...meta, id, relationType: type, fromId, toId, active: true,
      createdAt: prev?.["createdAt"] ?? matching?.["createdAt"] ?? meta.updatedAt,
      version: Number(prev?.["version"] ?? 0) + 1,
    };
  });
  const unchanged = (edge: Edge) => {
    const prev = current.edges.get(edge.id);
    return prev?.active && prev.toId === edge.toId && sameProps(prev, edge, Object.keys(provenance));
  };
  if (!legacy.length && next.every(unchanged)) return [];
  // A fixed slot ID prevents concurrent upserts from creating extra active edges.
  // Rewrite the whole set so each committed batch carries one complete selection.
  return [
    ...legacy.map((edge) => ({ ...edge, ...meta, active: false, version: Number(edge["version"] ?? 0) + 1 })),
    ...next,
  ].map((value) => ({ kind: "edge", value }));
}
