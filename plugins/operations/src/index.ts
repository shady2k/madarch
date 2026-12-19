import type { Plugin } from "@madarch/plugin-api";
import { graph } from "@madarch/contract-graph";
import type { Change, Graph, Page, Query, Scope } from "@madarch/contract-graph";
import { operations } from "@madarch/contract-operations";
import type { Operations } from "@madarch/contract-operations";

type Access = { scope: Scope; permissions: readonly string[]; signal: AbortSignal };
/** Notify synchronously on every access change, including expiry, before any pending commit. */
type Provider = { current(): Access; subscribe(listener: () => void): () => void };
type Input = Record<string, unknown>;
type Saved = { cursor: string; scope: Scope; signal: AbortSignal };
const names = ["graph.read", "graph.apply"] as const;
function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid input");
  return value as Input;
}
function current(provider: Provider, name: string): Access {
  const access = provider.current();
  access.signal.throwIfAborted();
  if (!access.permissions.includes(name) || !access.scope.graphId || !access.scope.subject)
    throw new Error("Forbidden");
  return access;
}
function visible(provider: Provider, name: string): boolean {
  try {
    current(provider, name);
    return true;
  } catch {
    return false;
  }
}
function query(input: Input): Query {
  if (input.cursor !== undefined && typeof input.cursor !== "string") throw new Error("Invalid cursor");
  if (input.limit !== undefined && (!Number.isInteger(input.limit) || Number(input.limit) <= 0))
    throw new Error("Invalid limit");
  return {
    ...(typeof input.cursor === "string" ? { cursor: input.cursor } : {}),
    ...(typeof input.limit === "number" ? { limit: input.limit } : {}),
  };
}
function same(a: Scope, b: Scope): boolean {
  return a.graphId === b.graphId && a.subject === b.subject && a.revision === b.revision;
}
function checked(provider: Provider, name: string, access: Access, signal: AbortSignal): void {
  signal.throwIfAborted();
  if (!same(access.scope, current(provider, name).scope)) throw new Error("Forbidden");
}
function changes(input: Input): readonly Change[] {
  if (!Array.isArray(input.changes)) throw new Error("Invalid changes");
  return input.changes.map((value: unknown) => {
    const item = object(value);
    if (typeof item.kind !== "string" || !("value" in item)) throw new Error("Invalid change");
    return { kind: item.kind, value: item.value };
  });
}
async function apply(backend: Graph, access: Access, input: Input, signal: AbortSignal): Promise<void> {
  if (typeof input.requestId !== "string") throw new Error("Invalid request");
  await backend.apply(access.scope, input.requestId, changes(input), signal);
}
function resolveQuery(input: Input, access: Access, cursors: Map<string, Saved>): Query {
  const q = query(input);
  if (!q.cursor) return q;
  const saved = cursors.get(q.cursor);
  if (!saved || saved.signal.aborted || !same(access.scope, saved.scope)) throw new Error("Invalid cursor");
  return { ...q, cursor: saved.cursor };
}
function savePage(page: Page, access: Access, cursors: Map<string, Saved>): Page {
  if (!page.cursor) return page;
  const cursor = crypto.randomUUID();
  cursors.set(cursor, { cursor: page.cursor, scope: { ...access.scope }, signal: access.signal });
  return { ...page, cursor };
}
function watch(provider: Provider, name: string, access: Access): { signal: AbortSignal; stop(): void } {
  const controller = new AbortController();
  const stop = provider.subscribe(() => {
    controller.abort();
  });
  try {
    checked(provider, name, access, controller.signal);
  } catch {
    controller.abort();
  }
  return { signal: controller.signal, stop };
}
async function invoke(
  backend: Graph,
  provider: Provider,
  cursors: Map<string, Saved>,
  name: string,
  value: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!names.includes(name as (typeof names)[number])) throw new Error("Unknown operation");
  const access = current(provider, name);
  const watcher = watch(provider, name, access);
  const combined = AbortSignal.any([access.signal, watcher.signal, ...(signal ? [signal] : [])]);
  try {
    combined.throwIfAborted();
    const input = object(value);
    if (name === "graph.apply") {
      await apply(backend, access, input, combined);
      checked(provider, name, access, combined);
      return;
    }
    const page = await backend.read(access.scope, resolveQuery(input, access, cursors), combined);
    checked(provider, name, access, combined);
    return savePage(page, access, cursors);
  } finally {
    watcher.stop();
  }
}
function makeApi(backend: Graph, provider: Provider, cursors: Map<string, Saved>): Operations {
  return {
    list: () => names.filter((name) => visible(provider, name)),
    describe: (name) => (names.includes(name as (typeof names)[number]) && visible(provider, name) ? name : undefined),
    invoke: (name, value, signal) => invoke(backend, provider, cursors, name, value, signal),
  };
}
function invalidate(provider: Provider, cursors: Map<string, Saved>): () => void {
  return provider.subscribe(() => {
    cursors.clear();
  });
}
export function createOperations(provider: Provider): Plugin {
  return {
    manifest: { id: "operations", requires: [graph.name], provides: [operations.name] },
    setup(ctx) {
      const backend = ctx.get(graph);
      if (!backend) throw new Error("Missing graph.v1");
      const cursors = new Map<string, Saved>();
      ctx.effect(() => {
        const unsubscribe = invalidate(provider, cursors);
        return () => {
          unsubscribe();
          cursors.clear();
        };
      });
      ctx.provide(operations, makeApi(backend, provider, cursors));
    },
  };
}
