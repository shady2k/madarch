import type { GraphTransaction, Justification, OrderedEdge } from "@madarch/contract-graph";
import { generateKeyBetween } from "fractional-indexing";

type Edge = { id: string; fromId: string; toId: string; position?: string; active: boolean; version: number };
type Node = Parameters<OrderedEdge["canRead"]>[0];
const value = <T>(r?: Justification) => (r?.fact as { value?: T } | undefined)?.value;
const fail = { conflict: "placement" } as const;
const live = (r: Justification) => !r.revokedAt && Date.parse(r.validFrom) <= Date.now();
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (a: Edge, b: Edge) => compare(a.position ?? "~", b.position ?? "~") || compare(a.id, b.id);

async function endpoints(tx: GraphTransaction, ids: readonly string[]) {
  const rows = await tx.getByIds(ids.map((id) => `node:${id}`));
  return new Map(rows.filter(live).map((row) => [row.id.slice(5), value<Node>(row)]));
}
function allowed(nodes: Awaited<ReturnType<typeof endpoints>>, o: OrderedEdge) {
  const [from, to] = [nodes.get(o.fromId), nodes.get(o.toId)];
  return from && to && from.id !== to.id && o.canRead(from) && o.canRead(to) && o.accepts(from, to);
}
function boundary(o: OrderedEdge, group: Edge[]) {
  const p = o.placement;
  if (!p || p.at === "last") return group.length;
  if (p.at === "first") return 0;
  if (!("edgeId" in p) || p.edgeId === o.id) return -1;
  const i = group.findIndex((e) => e.id === p.edgeId);
  return i < 0 ? -1 : i + Number(p.at === "after");
}
async function resolvedPosition(tx: GraphTransaction, o: OrderedEdge, group: Edge[], prev?: Edge) {
  const others = group.filter((e) => e.id !== o.id);
  const p = o.placement;
  const i = boundary(o, others);
  if (i < 0 || group.some((e) => typeof e.position !== "string")) return undefined;
  if (p && "edgeId" in p) {
    const anchor = others.find((e) => e.id === p.edgeId);
    if (!anchor) return undefined;
    const node = (await endpoints(tx, [anchor.toId])).get(anchor.toId);
    if (!node || !o.canRead(node)) return undefined;
  }
  if (prev?.active && group[i]?.id === o.id) return prev.position;
  const lo = others[i - 1]?.position ?? null,
    hi = others[i]?.position ?? null;
  if (lo !== null && lo === hi) return undefined;
  return generateKeyBetween(lo, hi);
}

export async function place(tx: GraphTransaction, o: OrderedEdge, actor: string, replay: boolean) {
  if (!tx.orderedEdges || !(await endpoints(tx, [o.fromId, o.toId]).then((ns) => allowed(ns, o)))) return fail;
  const rows = await tx.orderedEdges(o.fromId, o.relationType, false);
  const group = rows
    .filter(live)
    .map((r) => value<Edge>(r))
    .filter((e) => e !== undefined)
    .sort(sorted);
  const prev = value<Edge>((await tx.getByIds([`edge:${o.id}`]))[0]);
  if (replay) return { edge: prev };
  if (o.action === "move" && (!prev?.active || prev.version !== o.expectedVersion))
    return { conflict: "version" } as const;
  if (o.action === "unlink" && !prev?.active) return fail;
  if (o.singleOwner && o.action === "link") {
    const incoming = await tx.orderedEdges(o.toId, o.relationType, true);
    if (incoming.some((r) => live(r) && r.id !== `edge:${o.id}`)) return fail;
  }
  const kept = o.action === "link" && prev?.active && !o.placement;
  const position = kept || o.action === "unlink" ? prev?.position : await resolvedPosition(tx, o, group, prev);
  if (o.action !== "unlink" && !kept && position === undefined) return fail;
  if (prev?.active && o.action !== "unlink" && position === prev.position) return { edge: prev };
  const meta = o.action === "link" ? o.metadata : undefined;
  const now = new Date().toISOString();
  const edge = {
    createdAt: now,
    ...prev,
    ...meta,
    id: o.id,
    fromId: o.fromId,
    toId: o.toId,
    relationType: o.relationType,
    active: o.action !== "unlink",
    version: (prev?.version ?? 0) + 1,
    updatedAt: now,
    updatedBy: actor,
    position,
  };
  return { edge, changed: true };
}
