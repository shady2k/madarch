import type { PluginContext } from "@madarch/plugin-api";

type Entry = Parameters<Parameters<NonNullable<PluginContext["logs"]>["subscribe"]>[0]>[0];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const id = (value: unknown) => (typeof value === "string" && uuid.test(value) ? value : undefined);
const time = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const errors = new Set(["Error", "TypeError", "RangeError", "AbortError", "ValidationError", "ZodError"]);
const identifier = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const safeIdentifier = (value: unknown) => (typeof value === "string" && identifier.test(value) ? value : undefined);
type Span = {
  spanId: string;
  parentSpanId?: string;
  traceId: string;
  span: string;
  startOffsetMs: number;
  durationMs: number;
  status: "ok" | "error";
  errorType?: string;
  errorCode?: string;
  plugin?: string;
};
type Tree = { start: number; pending: Set<string>; spans: Span[]; lost: boolean; ended: boolean };

type Anchor = { key: string; parent?: string; traceId: string; at: number; root: boolean };
function anchor(f: Entry["fields"]): Anchor | undefined {
  const key = id(f.spanId),
    parent = id(f.parentSpanId),
    traceId = id(f.traceId),
    at = time(f.startedAt);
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
const safeError = (value: unknown) => (typeof value === "string" && errors.has(value) ? value : undefined);
const safeSpan = (a: Anchor, f: Entry["fields"]) => safeIdentifier(f.span) ?? (a.root ? "operations.invoke" : "span");
function safeStatus(value: unknown): Span["status"] | undefined {
  return value === "ok" || value === "error" ? value : undefined;
}
function optionalFields(f: Entry["fields"]) {
  const errorType = safeError(f.errorType);
  const errorCode = safeIdentifier(f.errorCode);
  const plugin = safeIdentifier(f.plugin);
  return {
    ...(errorType && { errorType }),
    ...(errorCode && { errorCode }),
    ...(plugin && { plugin }),
  };
}
function project(a: Anchor, tree: Tree, f: Entry["fields"]): Span | undefined {
  const durationMs = time(f.durationMs);
  const status = safeStatus(f.status);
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
  private start(a: Anchor) {
    const root = a.root ? a.key : this.roots.get(a.parent ?? "");
    if (!root) return;
    const tree = a.root
      ? { start: a.at, pending: new Set<string>(), spans: [], lost: false, ended: false }
      : this.trees.get(root);
    if (!tree) return;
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
    const tree = root && this.trees.get(root);
    if (!tree) return;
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
  read(spanId: string, traceId: string) {
    const tree = this.trees.get(spanId);
    if (!tree) return { spans: [], complete: false };
    const spans = tree.spans.filter((span) => span.traceId === traceId);
    const visible = new Set(spans.map((span) => span.spanId));
    return {
      complete: tree.ended && !tree.lost && spans.length === tree.spans.length,
      spans: spans.map(({ parentSpanId, ...span }) => ({
        ...span,
        ...(parentSpanId && visible.has(parentSpanId) && { parentSpanId }),
      })),
    };
  }
}
