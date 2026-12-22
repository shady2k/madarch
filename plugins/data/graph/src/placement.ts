import type { ApplyOutcome, Change, GraphTransaction, Justification, OrderedEdge } from "@madarch/contract-graph";
import { generateKeyBetween } from "fractional-indexing";

type Edge = {
  id: string;
  fromId: string;
  toId: string;
  relationType: string;
  position?: string | undefined;
  active: boolean;
  version: number;
};
type Node = Parameters<OrderedEdge["canRead"]>[0];
type Result =
  | { conflict: NonNullable<ApplyOutcome["conflict"]> }
  | { conflict?: never; changes: Change[]; value?: ApplyOutcome["value"] };
const value = <T>(r?: Justification) => (r?.fact as { value?: T } | undefined)?.value;
const fail = { conflict: "placement" } as const;
export const isVisible = (r: Justification, at: number) =>
  Date.parse(r.validFrom) <= at && (r.revokedAt === undefined || Date.parse(r.revokedAt) > at);
export const orderedIntent = (
  { action, id, fromId, toId, relationType, placement, expectedVersion, metadata, singleOwner }: OrderedEdge,
  actor: string,
) => [
  "ordered",
  actor,
  action,
  id,
  fromId,
  toId,
  relationType,
  placement,
  expectedVersion,
  metadata,
  singleOwner === true,
];
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (a: Edge, b: Edge) => compare(a.position ?? "~", b.position ?? "~") || compare(a.id, b.id);

async function endpoints(tx: GraphTransaction, ids: readonly string[], at: number) {
  return (await tx.getByIds(ids.map((id) => `node:${id}`))).filter((r) => isVisible(r, at)).map((r) => value<Node>(r));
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
  if (prev?.active && group[i]?.id === prev.id) return prev.position;
  const lo = others[i - 1]?.position ?? null,
    hi = others[i]?.position ?? null;
  return lo !== null && lo === hi ? undefined : generateKeyBetween(lo, hi);
}
const output = (edge: Edge, changed: boolean): Result => {
  const { position: _position, ...entity } = edge;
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
export async function place(tx: GraphTransaction, o: OrderedEdge, actor: string, replay: boolean): Promise<Result> {
  const at = Date.now();
  if (!tx.orderedEdges || !(await allowed(tx, o, at))) return fail;
  const live = (r: Justification) => isVisible(r, at);
  const rows = await tx.orderedEdges(o.fromId, o.relationType, false);
  const group = rows
    .filter(live)
    .flatMap((r) => value<Edge>(r) ?? [])
    .sort(sorted);
  const others = group.filter((e) => e.id !== o.id);
  const i = await boundary(tx, o, others, at);
  if (i < 0) return fail;
  if (
    o.singleOwner &&
    o.action === "link" &&
    (await tx.orderedEdges(o.toId, o.relationType, true)).some((r) => live(r) && r.id !== `edge:${o.id}`)
  )
    return fail;
  if (replay) return { changes: [] };
  const prev = group.find((e) => e.id === o.id);
  if (o.action === "move" && (!prev || prev.version !== o.expectedVersion)) return { conflict: "version" };
  if (o.action === "unlink" && !prev) return fail;
  if (prev && o.action === "link" && !o.placement) return output(prev, false);
  const position = o.action === "unlink" ? prev?.position : rank(group, others, i, prev);
  if (o.action !== "unlink" && position === undefined) return fail;
  if (prev && o.action !== "unlink" && position === prev.position) return output(prev, false);
  const stored = prev ?? value<Edge>((await tx.getByIds([`edge:${o.id}`]))[0]);
  return output(build(o, actor, new Date(at).toISOString(), position, stored), true);
}
