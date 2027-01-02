import { PublicOperationError } from "@madarch/contract-operations";
import { readSnapshot, type Access, type Edge, type RecordData, type Runtime, type Snapshot } from "./graph.ts";
import { edgeId, requiredEdgeId } from "./identity.ts";
import { checkId } from "./relations.ts";
import { sameProps, string, type EntitySchema } from "./schema.ts";

type Meta = { updatedAt: string; updatedBy: string };
type RequiredRules = NonNullable<EntitySchema["relations"]["required"]>;
type RequiredRule = RequiredRules[string];

function parseTargets(input: RecordData, rules: RequiredRules) {
  for (const type of Object.keys(input)) {
    if (!Object.hasOwn(rules, type)) throw new Error(`Unknown required relation: ${type}`);
  }
  return Object.entries(rules).flatMap(([type, rule]) => {
    const raw = input[type];
    if (raw === undefined) throw new Error(`Missing required relation: ${type}`);
    if (!Array.isArray(raw) || raw.length !== rule.count)
      throw new Error(`Expected ${String(rule.count)} target(s) for ${type}`);
    const ids = Array.from(raw, (target) => checkId(string(target)));
    if (new Set(ids).size !== ids.length) throw new Error(`Duplicate targets for ${type}`);
    return ids.map((toId, slot) => ({ type, rule, toId, slot }));
  });
}

export async function planRequired(
  rt: Runtime,
  a: Access,
  schema: EntitySchema,
  input: RecordData,
  fromId: string,
  owner?: string,
) {
  const rules = schema.relations.required ?? {};
  const targets = parseTargets(input, rules);
  const planned = await Promise.all(
    targets.map(async (target) => ({
      ...target,
      id: await requiredEdgeId(target.type, fromId, target.slot),
      membership:
        owner && target.rule.targetOwnerRelation
          ? await edgeId(target.rule.targetOwnerRelation, target.toId, owner)
          : undefined,
    })),
  );
  const current = await readSnapshot(rt.graph, a.scope, a.signal, rt.maxPages, {
    edgeEndpointId: fromId,
    limit: rt.pageSize ?? 200,
  });
  const ids = planned.flatMap(({ id, toId, membership }) => [
    `node:${toId}`,
    `edge:${id}`,
    ...(membership ? [`edge:${membership}`] : []),
  ]);
  const legacyIds: string[] = [];
  for (const e of current.edges.values()) {
    if (e.fromId === fromId && Object.hasOwn(rules, e.relationType)) legacyIds.push(e.id);
  }
  return { planned, legacyIds, ids: [...ids, ...legacyIds.map((id) => `edge:${id}`)] };
}

type Plan = Awaited<ReturnType<typeof planRequired>>;
const matchesOwner = (link: Edge | undefined, from: string, owner: string | undefined, relation: string) =>
  link?.active && link.fromId === from && link.toId === owner && link.relationType === relation;
const targetTypes = (spec: RequiredRule) => (typeof spec.target === "string" ? [spec.target] : spec.target);
function checkTargetNode(type: string, toId: string, spec: RequiredRule, nodes: Snapshot["nodes"], fromId: string) {
  const allowed = targetTypes(spec);
  if (fromId === toId || !allowed.includes(nodes.get(toId)?.entityType ?? ""))
    throw new PublicOperationError("validation", undefined, [
      {
        code: "invalid_required_target",
        path: `/requiredRelations/${type}`,
        message: `Expected a visible ${allowed.join(" or ")} target.`,
        fix: "Select an existing target of an allowed type.",
      },
    ]);
}
function checkTargetOwner(
  type: string,
  toId: string,
  spec: RequiredRule,
  edges: Snapshot["edges"],
  membership: string | undefined,
  owner: string | undefined,
) {
  const link = membership ? edges.get(membership) : undefined;
  if (spec.targetOwnerRelation && !matchesOwner(link, toId, owner, spec.targetOwnerRelation))
    throw new PublicOperationError("validation", undefined, [
      {
        code: "invalid_target_owner",
        path: `/requiredRelations/${type}`,
        message: "The target must belong to the same owner.",
        fix: "Select a target that already belongs to the owner supplied in ownerId.",
      },
    ]);
}
function checkTargets({ planned }: Plan, { nodes, edges }: Snapshot, fromId: string, owner?: string) {
  for (const { type, toId, rule, membership } of planned) {
    checkTargetNode(type, toId, rule, nodes, fromId);
    checkTargetOwner(type, toId, rule, edges, membership, owner);
  }
}

function legacyEdges({ planned, legacyIds }: Plan, { edges }: Snapshot) {
  const slots = new Set(planned.map(({ id }) => id));
  return legacyIds.map((id) => edges.get(id)).filter((e): e is Edge => Boolean(e?.active && !slots.has(e.id)));
}

function slotEdge(
  target: Plan["planned"][number],
  prev: Edge | undefined,
  legacy: Edge[],
  meta: Meta,
  provenance: RecordData,
  fromId: string,
): Edge {
  const { id, type, toId } = target;
  const matching = prev?.toId === toId ? prev : legacy.find((e) => e.relationType === type && e.toId === toId);
  const createdAt = (prev ?? matching)?.["createdAt"] ?? meta.updatedAt;
  return {
    ...matching,
    ...provenance,
    ...meta,
    id,
    relationType: type,
    fromId,
    toId,
    active: true,
    createdAt,
    version: Number(prev?.["version"] ?? 0) + 1,
  };
}

export function requiredChanges(
  plan: Plan | undefined,
  current: Snapshot,
  fromId: string,
  owner: string | undefined,
  meta: Meta,
  provenance: RecordData,
) {
  if (!plan) return [];
  checkTargets(plan, current, fromId, owner);
  const legacy = legacyEdges(plan, current);
  const next = plan.planned.map((t) => slotEdge(t, current.edges.get(t.id), legacy, meta, provenance, fromId));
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
