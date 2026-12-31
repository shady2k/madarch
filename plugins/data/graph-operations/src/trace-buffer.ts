import type { EventTraceSpan, EventsTraceResult } from "@madarch/contract-graph/operations";
import type { PluginContext } from "@madarch/plugin-api";
import { z } from "zod";

type Entry = Parameters<Parameters<NonNullable<PluginContext["logs"]>["subscribe"]>[0]>[0];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const errors = new Set(["Error", "TypeError", "RangeError", "AbortError", "ValidationError", "ZodError"]);
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const id = z.string().regex(uuid);
const time = z.number().nonnegative();
const safeIdentifier = z.string().regex(identifier);
const statusField = z.enum(["ok", "error"]);
const errorField = z.string().refine((value) => errors.has(value));
type Tree = {
  traceId: string;
  start: number;
  pending: Set<string>;
  spans: EventTraceSpan[];
  lost: boolean;
  ended: boolean;
};

type Anchor = { key: string; parent?: string; traceId: string; at: number; root: boolean };
function anchor(f: Entry["fields"]): Anchor | undefined {
  const key = id.safeParse(f.spanId).data,
    parent = id.safeParse(f.parentSpanId).data,
    traceId = id.safeParse(f.traceId).data,
    at = time.safeParse(f.startedAt).data;
  if (!key || !traceId || at === undefined) return;
  return {
    key,
    ...(parent && { parent }),
    traceId,
    at,
    root: f.plugin === "operations" && f.span === "operations.invoke",
  };
}
const visibleParent = (a: Anchor) => (a.root ? undefined : a.parent);
const safeSpan = (a: Anchor, f: Entry["fields"]) =>
  safeIdentifier.safeParse(f.span).data ?? (a.root ? "operations.invoke" : "span");
function optionalFields(f: Entry["fields"]) {
  const errorType = errorField.safeParse(f.errorType).data;
  const errorCode = safeIdentifier.safeParse(f.errorCode).data;
  const plugin = safeIdentifier.safeParse(f.plugin).data;
  return {
    ...(errorType && { errorType }),
    ...(errorCode && { errorCode }),
    ...(plugin && { plugin }),
  };
}
function project(a: Anchor, tree: Tree, f: Entry["fields"]): EventTraceSpan | undefined {
  const durationMs = time.safeParse(f.durationMs).data;
  const status = statusField.safeParse(f.status).data;
  if (durationMs === undefined || status === undefined) return;
  const parentSpanId = visibleParent(a);
  return {
    spanId: a.key,
    traceId: a.traceId,
    ...(parentSpanId && { parentSpanId }),
    span: safeSpan(a, f),
    durationMs,
    status,
    startOffsetMs: Math.max(0, a.at - tree.start),
    ...optionalFields(f),
  };
}
const newTree = ({ traceId, at }: Anchor): Tree => ({
  traceId,
  start: at,
  pending: new Set(),
  spans: [],
  lost: false,
  ended: false,
});
export const DEFAULT_TRACE_SPAN_LIMIT = 10_000;

export class TraceBuffer {
  private readonly trees = new Map<string, Tree>();
  private readonly roots = new Map<string, string>();
  private count = 0;
  constructor(private readonly limit = DEFAULT_TRACE_SPAN_LIMIT) {}
  private forget(root: string, tree: Tree) {
    for (const key of tree.pending) this.roots.delete(key);
    this.count -= tree.pending.size + tree.spans.length;
    this.trees.delete(root);
  }
  private reserve(root: string, tree: Tree) {
    const oldest = this.trees.entries().next().value;
    if (
      tree.pending.size + tree.spans.length >= Math.min(this.limit, 250) ||
      (this.count >= this.limit && oldest?.[0] === root)
    ) {
      return false;
    }
    if (this.count >= this.limit && oldest) this.forget(...oldest);
    return true;
  }
  private rootFor(a: Anchor) {
    return a.root ? a.key : this.roots.get(a.parent ?? "");
  }
  private start(a: Anchor) {
    const root = this.rootFor(a);
    if (!root) return;
    const tree = a.root ? newTree(a) : this.trees.get(root);
    if (tree?.traceId !== a.traceId) return;
    if (!this.reserve(root, tree)) {
      tree.lost = true;
      return;
    }
    if (a.root) this.trees.set(root, tree);
    tree.pending.add(a.key);
    this.roots.set(a.key, root);
    this.count++;
  }
  private finish(a: Anchor, f: Entry["fields"]) {
    const root = this.roots.get(a.key);
    const tree = root === undefined ? undefined : this.trees.get(root);
    if (tree?.traceId !== a.traceId) return;
    this.roots.delete(a.key);
    tree.pending.delete(a.key);
    const span = project(a, tree, f);
    if (span) tree.spans.push(span);
    else {
      tree.lost = true;
      this.count--;
    }
    if (a.key !== root) return;
    tree.ended = true;
    if (tree.pending.size) tree.lost = true;
    for (const pending of tree.pending) this.roots.delete(pending);
    this.count -= tree.pending.size;
    tree.pending.clear();
  }
  observe({ message, fields }: Entry) {
    if (message !== "span.start" && message !== "span.end") return;
    const a = anchor(fields);
    if (!a) return;
    if (message === "span.start") this.start(a);
    else this.finish(a, fields);
  }
  read(spanId: string, traceId: string): EventsTraceResult {
    const tree = this.trees.get(spanId);
    if (!tree || tree.traceId !== traceId) return { spans: [], complete: false };
    const { spans } = tree;
    const visible = new Set(spans.map((span) => span.spanId));
    return {
      complete: tree.ended && !tree.lost,
      spans: spans.map(({ parentSpanId, ...span }) => ({
        ...span,
        ...(parentSpanId && visible.has(parentSpanId) && { parentSpanId }),
      })),
    };
  }
}
