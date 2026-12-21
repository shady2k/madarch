import { useEffect, useRef, useState } from "react";
import { record, type UiComponentContext } from "@madarch/contract-ui";

export interface NamedEvent {
  readonly entityType?: string;
  readonly entityId?: string;
  readonly summary?: string;
}

const EDGE_RE = /^([a-z][a-z0-9_.-]*):([a-z0-9][a-z0-9._-]*):([a-z0-9][a-z0-9._-]*)$/i;

export function parseEdge(raw: string | undefined) {
  const m = raw ? EDGE_RE.exec(raw.replace(/^edge:/, "")) : null;
  return m?.[1] && m[2] && m[3] ? { rel: m[1], fromId: m[2], toId: m[3] } : undefined;
}

function rowEntry(raw: unknown): readonly [string, string] | undefined {
  const r = record(raw);
  const label = ["title", "name", "path"].map((k) => r?.[k]).find((v): v is string => typeof v === "string");
  return typeof r?.id === "string" && label ? [r.id, label] : undefined;
}

function addNames(next: Map<string, string>, raw: unknown): void {
  const rows = record(raw)?.items;
  if (!Array.isArray(rows)) return;
  for (const x of rows as unknown[]) {
    const pair = rowEntry(x);
    if (pair) next.set(pair[0], pair[1]);
  }
}

function neededOps(ctx: UiComponentContext, items: readonly NamedEvent[], done: Set<string>): string[] {
  const list = ctx.operations.map((o) => o.name).filter((n) => n.endsWith(".list"));
  const out = new Set<string>();
  const add = (op?: string) => {
    if (op && !done.has(op) && list.includes(op)) out.add(op);
  };
  for (const i of items) {
    const e = parseEdge(i.summary) ?? parseEdge(i.entityId);
    if (e) {
      [e.fromId, e.toId].forEach((id) => {
        add(list.find((n) => id.startsWith(`${n.slice(0, -5)}-`)));
      });
    }
    if (i.entityType && (e || !i.summary || i.summary === i.entityId)) add(`${i.entityType}.list`);
  }
  return [...out];
}

export function useEntityNames(ctx: UiComponentContext, items: readonly NamedEvent[]): ReadonlyMap<string, string> {
  const loaded = useRef(new Set<string>());
  const [names, setNames] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    const ops = neededOps(ctx, items, loaded.current);
    if (!ops.length) return;
    ops.forEach((op) => {
      loaded.current.add(op);
    });
    void Promise.all(ops.map((op) => ctx.invoke(op, { limit: 200 }, ctx.signal).catch(() => null))).then((pages) => {
      if (ctx.signal.aborted) return;
      setNames((prev) => {
        const next = new Map(prev);
        pages.forEach((p) => {
          addNames(next, p);
        });
        return next;
      });
    });
  }, [ctx, items]);
  return names;
}
