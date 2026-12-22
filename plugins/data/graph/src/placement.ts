import type { ApplyOutcome, Change, GraphTransaction, Justification, OrderedEdge } from "@madarch/contract-graph";
import { generateKeyBetween } from "fractional-indexing";
type Edge = { id: string; toId: string; position?: string | undefined; version: number };
type Node = Parameters<OrderedEdge["canRead"]>[0];
type Result =
  | { conflict: NonNullable<ApplyOutcome["conflict"]>; changes?: never; value?: never }
  | { conflict?: never; changes: Change[]; value?: ApplyOutcome["value"] };
const fail = { conflict: "placement" } as const;
type Prepared = Promise<Result | undefined>;
type Intent = OrderedEdge | undefined;
export const isVisible = (r: Justification, at: number) =>
  Date.parse(r.validFrom) <= at && (r.revokedAt === undefined || Date.parse(r.revokedAt) > at);
export function orderedIntent(o: OrderedEdge, actor: string) {
  const target = [o.action, o.id, o.fromId, o.toId, o.relationType];
  return ["ordered", actor, target, o.placement, o.expectedVersion, o.metadata, Boolean(o.singleOwner)];
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
async function endpoints(tx: GraphTransaction, ids: readonly string[], at: number) {
  return (await tx.getByIds(ids.map((id) => `node:${id}`)))
    .filter((r) => isVisible(r, at))
    .map((r) => (r.fact as { value?: Node } | null)?.value);
}
async function allowed(tx: GraphTransaction, o: OrderedEdge, at: number) {
  const ns = await endpoints(tx, [o.fromId, o.toId], at);
  const [from, to] = [ns.find((n) => n?.id === o.fromId), ns.find((n) => n?.id === o.toId)];
  return from && to && from.id !== to.id && o.canRead(from) && o.canRead(to) && o.accepts(from, to);
}
async function boundary(tx: GraphTransaction, o: OrderedEdge, group: Edge[], at: number) {
  const p = o.placement;
  if (!p || p.at === "last") return group.length;
  if (p.at === "first") return 0;
  if (!("edgeId" in p)) return -1;
  const i = group.findIndex((e) => e.id === p.edgeId);
  const anchor = group[i];
  const [node] = anchor ? await endpoints(tx, [anchor.toId], at) : [];
  return node && o.canRead(node) ? i + Number(p.at === "after") : -1;
}
function rank(group: Edge[], others: Edge[], i: number, prev?: Edge) {
  if (group.some((e) => typeof e.position !== "string")) return undefined;
  return prev && group[i] === prev ? prev.position : between(others, i);
}
function between(others: Edge[], i: number) {
  const lo = others[i - 1]?.position ?? null,
    hi = others[i]?.position ?? null;
  return lo !== null && lo === hi ? undefined : generateKeyBetween(lo, hi);
}
const output = (edge: Edge, changed: boolean): Result => {
  const entity = { ...edge };
  delete entity.position;
  return {
    changes: changed ? [{ kind: "edge", value: edge }] : [],
    value: { entity, ...(!changed && { unchanged: true }) },
  };
};
function build(o: OrderedEdge, actor: string, now: string, position: string | undefined, prev?: Edge) {
  const { id, fromId, toId, relationType } = o;
  return {
    createdAt: now,
    ...prev,
    ...(o.action === "link" && o.metadata),
    id,
    fromId,
    toId,
    relationType,
    position,
    active: o.action !== "unlink",
    version: (prev?.version ?? 0) + 1,
    updatedAt: now,
    updatedBy: actor,
  };
}
export async function place(tx: GraphTransaction, o: Intent, actor: string, replay: boolean): Prepared {
  if (!o) return undefined;
  const at = Date.now(),
    live = (r: Justification) => isVisible(r, at);
  if (!tx.orderedEdges || !(await allowed(tx, o, at))) return fail;
  const group = (await tx.orderedEdges(o.fromId, o.relationType, false))
    .filter(live)
    .flatMap((r) => (r.fact as { value?: Edge } | null)?.value ?? [])
    .sort((a, b) => compare(a.position ?? "~", b.position ?? "~") || compare(a.id, b.id));
  const others = group.filter((e) => e.id !== o.id);
  const i = await boundary(tx, o, others, at);
  if (i < 0) return fail;
  if (!(await ownerAllowed(tx, o, live))) return fail;
  return replay ? { changes: [] } : change(tx, o, actor, at, { group, others, i });
}
async function ownerAllowed(tx: GraphTransaction, o: OrderedEdge, live: (r: Justification) => boolean) {
  if (!o.singleOwner || o.action !== "link") return true;
  const rows = await tx.orderedEdges?.(o.toId, o.relationType, true);
  return rows?.every((r) => !live(r) || r.id === `edge:${o.id}`) === true;
}
type Gap = { group: Edge[]; others: Edge[]; i: number };
async function change(tx: GraphTransaction, o: OrderedEdge, actor: string, at: number, { group, others, i }: Gap) {
  const prev = group.find((e) => e.id === o.id);
  if (stale(o, prev)) return { conflict: "version" } as const;
  if (o.action === "unlink") return unlink(o, actor, at, prev);
  if (prev && keep(o)) return output(prev, false);
  const position = rank(group, others, i, prev);
  if (position === undefined) return fail;
  if (prev?.position === position) return output(prev, false);
  const stored = await previous(tx, o.id);
  return output(build(o, actor, new Date(at).toISOString(), position, stored), true);
}
const unlink = (o: OrderedEdge, actor: string, at: number, prev?: Edge) =>
  prev ? output(build(o, actor, new Date(at).toISOString(), prev.position, prev), true) : fail;
async function previous(tx: GraphTransaction, id: string) {
  const [row] = await tx.getByIds([`edge:${id}`]);
  return (row?.fact as { value?: Edge } | undefined)?.value;
}
const keep = (o: OrderedEdge) => o.action === "link" && !o.placement;
const stale = (o: OrderedEdge, prev?: Edge) => o.action === "move" && (!prev || prev.version !== o.expectedVersion);
