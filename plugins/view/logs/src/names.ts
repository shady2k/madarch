import { useEffect, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";

type NamedEvent = { topic: string; entityType?: string; entityId?: string; summary?: string; payload?: unknown };
type Target = { readonly id: string; readonly op: string; readonly input: object };
const EDGE_RE = /^([a-z][a-z0-9_.-]*):([a-z0-9][a-z0-9._-]*):([a-z0-9][a-z0-9._-]*)$/i;
export const isRelation = (topic: string) => topic === "relation.created" || topic === "relation.deleted";
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
const pickLabel = (r: ReturnType<typeof record>, id: string) => {
  const v = ["title", "name", "path"].map((k) => str(r?.[k])).find((x) => x !== undefined);
  return v && v !== id ? v : undefined;
};
function parseEdge(raw?: string) {
  const m = raw ? EDGE_RE.exec(raw.replace(/^edge:/, "")) : null;
  return m?.[1] && m[2] && m[3] ? { rel: m[1], fromId: m[2], toId: m[3] } : undefined;
}
function payloadEdge(raw: unknown) {
  const p = record(raw);
  const [rel, fromId, toId] = [str(p?.relationType), str(p?.fromId), str(p?.toId)];
  return rel && fromId && toId ? { rel, fromId, toId } : undefined;
}
export const edgeOf = (item: NamedEvent) =>
  isRelation(item.topic)
    ? (payloadEdge(item.payload) ?? parseEdge(item.summary) ?? parseEdge(item.entityId))
    : undefined;
const lookup = (ops: Set<string>, id: string, et?: string): Target | undefined =>
  et && ops.has(`${et}.get`)
    ? { id, op: `${et}.get`, input: { id } }
    : ops.has("graph.show")
      ? { id, op: "graph.show", input: { id, include: [] } }
      : undefined;
function targets(ctx: UiComponentContext, items: readonly NamedEvent[], skip: Set<string>): Target[] {
  const [ops, want] = [new Set(ctx.operations.map((o) => o.name)), new Map<string, string | undefined>()];
  for (const i of items) {
    const e = edgeOf(i);
    if (e) {
      want.set(e.fromId, want.get(e.fromId));
      want.set(e.toId, want.get(e.toId));
    } else if (i.entityId && (!i.summary || i.summary === i.entityId)) want.set(i.entityId, i.entityType);
  }
  return [...want].flatMap(([id, et]) => (skip.has(id) ? [] : [lookup(ops, id, et)].filter((x) => x !== undefined)));
}
function resolveResult(t: Target, res: unknown) {
  const r = record(res);
  if (t.op === "graph.show") {
    if (!r) return { id: t.id, ok: false };
    const result: { readonly status?: unknown } = r;
    const label = result.status === "unknown" ? undefined : pickLabel(r, t.id);
    return { id: t.id, ok: true, ...(label ? { label } : {}) };
  }
  const label = pickLabel(record(r?.entity) ?? r, t.id);
  return { id: t.id, ok: res !== undefined, ...(label ? { label } : {}) };
}
async function fetchName(ctx: UiComponentContext, t: Target) {
  try {
    return resolveResult(t, await ctx.invoke(t.op, t.input, ctx.signal));
  } catch {
    return { id: t.id, ok: false };
  }
}
export function useEntityNames(ctx: UiComponentContext, items: readonly NamedEvent[], tick = 0) {
  const [done, busy, meta] = [useRef(new Set<string>()), useRef(new Set<string>()), useRef({ ctx, tick })];
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (meta.current.ctx !== ctx || meta.current.tick !== tick) {
      if (meta.current.ctx !== ctx) setNames(new Map());
      [done.current, meta.current] = [new Set(), { ctx, tick }];
    }
    const todo = targets(ctx, items, new Set([...done.current, ...busy.current]));
    if (!todo.length) return;
    todo.forEach((t) => void busy.current.add(t.id));
    void Promise.all(todo.map((t) => fetchName(ctx, t))).then((rows) => {
      todo.forEach((t) => void busy.current.delete(t.id));
      if (ctx.signal.aborted) return;
      rows.filter((r) => r.ok).forEach((r) => void done.current.add(r.id));
      const found = rows.filter((r): r is { id: string; ok: boolean; label: string } => Boolean(r.label));
      if (found.length) setNames((p) => new Map([...p, ...found.map((r) => [r.id, r.label] as const)]));
    });
  }, [ctx, items, tick]);
  return names;
}
export async function searchGraphIds(ctx: UiComponentContext, query: string, sig: AbortSignal): Promise<string[]> {
  if (!ctx.operations.some((o) => o.name === "graph.search")) return [];
  const res = record(await ctx.invoke("graph.search", { query, limit: 5 }, sig).catch(() => null));
  const rows = Array.isArray(res?.items) ? (res.items as unknown[]) : [];
  return rows.map((x) => str(record(x)?.id)).filter((v): v is string => v !== undefined);
}
export const matchIds = (names: ReadonlyMap<string, string>, extra: readonly string[], search: string) => {
  const q = search.toLowerCase();
  const local = [...names].filter(([, l]) => l.toLowerCase().includes(q)).map(([id]) => id);
  return [...new Set([...local, ...extra])].filter((id) => id.toLowerCase() !== q).slice(0, 5);
};
