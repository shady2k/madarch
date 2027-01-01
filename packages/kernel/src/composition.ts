import { bindEventConsumer, scopedService, type ManifestEvent } from "@madarch/contract-queue";
import { Context, type Fiber, type FiberState } from "@deepseek-ai/cordis";
import { requireMethods, type PluginContext, type ServiceToken, type ServiceConsumer } from "@madarch/plugin-api";
import * as C from "./capabilities.ts";
import { record, tracked, type ErrorValue } from "./effects.ts";
import type { KernelValue, Observability } from "./observability.ts";
import type { Tracer } from "./tracing.ts";
// Cordis 4.2.1 declares FiberState as a const enum, but does not export it at runtime.
const states = ["pending", "loading", "active", "failed", "disposed", "unloading"] as const;
interface Entry {
  fiber: Fiber;
  caps: C.FrozenCaps;
  state: ReturnType<ServiceConsumer["state"]>;
  errors: ErrorValue[];
  abort: () => void;
}
type Registry = () => readonly ManifestEvent[];
const serviceEntry = (ctx: Context, key: string) =>
  ctx.get(key) as
    | { version: string; value: KernelValue; scoped?: (binding: ServiceConsumer) => KernelValue }
    | undefined;
const read = (ctx: Context, { key, version }: { key: string; version: string }) => {
  const entry = serviceEntry(ctx, key);
  return entry && C.atLeast(entry.version, version) ? entry : undefined;
};
function missing(fiber: Fiber, caps: C.FrozenCaps): string[] {
  return caps.requires.flatMap((key) => {
    const version = caps.read.get(key) ?? "";
    return read(fiber.ctx, { key, version })?.value === undefined
      ? [`${key.slice(0, key.indexOf("@"))}@${version}`]
      : [];
  });
}
function contextFor(
  ctx: Context,
  { caps, errors }: Entry,
  binding: Omit<ServiceConsumer, "extensions">,
  tracing: Tracer,
  logs: PluginContext["logs"],
  optionalScope: () => Context,
): PluginContext {
  const effect: PluginContext["effect"] = (setup) => tracked((run) => ctx.effect(run), setup, errors);
  return {
    get: <T>(token: ServiceToken<T>): T | undefined => {
      const { key, version } = C.requireCapability(caps, token, "read");
      const entry = read(caps.requires.includes(key) ? ctx : optionalScope(), { key, version });
      return scopedService(entry, binding, caps.consumed.get(key)) as T | undefined;
    },
    provide: <T>(token: ServiceToken<T>, value: T, forConsumer?: (binding: ServiceConsumer) => T) => {
      const { key, version } = C.admitProvide(caps, token, value);
      requireMethods(token, value);
      const wrap = (service: T) => tracing.wrapService(caps.id, token, service);
      const scoped = forConsumer && ((binding: ServiceConsumer) => wrap(forConsumer(binding)));
      return effect(() => ctx.provide(key, { version, value: wrap(value), scoped }));
    },
    effect,
    log: tracing.loggerFor(caps.id),
    ...(caps.observeLogs && logs ? { logs } : {}),
    currentSpan: tracing.currentSpan,
    withSpan: <T>(name: string, fn: () => T | Promise<T>, meta?: Readonly<{ requestId?: string }>): Promise<T> =>
      tracing.withSpan(name, fn, { ...meta, plugin: caps.id }),
    signal: binding.signal,
  };
}
const snapshot = ({ fiber, caps, errors }: Entry) => ({
  id: caps.id,
  state: states[fiber.state],
  missingRequires: states[fiber.state] === "pending" ? missing(fiber, caps) : undefined,
  errors: errors.length ? [...errors] : undefined,
});
export class Composition {
  private readonly fibers = new Map<string, Entry>();
  private readonly failed = new Map<string, ReturnType<typeof snapshot>>();
  private stopped = false;
  stagedEvents: readonly ManifestEvent[] = [];
  private eventSources = { staged: () => this.stagedEvents, live: () => this.live.events() };
  private readonly scope: Context;
  constructor(
    readonly tracer: Tracer,
    private readonly logs?: Observability["subscribeWhen"],
    private readonly base = new Context(),
    private readonly labels = new Map<string, symbol>(),
    private readonly live: { scope: Context; events: Registry } = { scope: base, events: () => [] },
  ) {
    this.scope = [...labels].reduce((ctx, [key, label]) => ctx.isolate(key, label), base);
  }
  fork(ids: ReadonlySet<string>): Composition {
    // Only staged providers get new Cordis slots; unchanged injections keep their identity.
    const labels = new Map(this.labels);
    for (const [id, entry] of this.fibers)
      if (ids.has(id)) for (const key of entry.caps.provide.keys()) labels.set(key, Symbol(key));
    const next = new Composition(this.tracer, this.logs, this.base, labels, this.live);
    for (const [id, entry] of this.fibers) if (!ids.has(id)) next.fibers.set(id, entry);
    return next;
  }
  publish(events: Registry, ids?: ReadonlySet<string>, previous?: Composition): void {
    for (const entry of previous?.select(ids) ?? []) entry.state = "revoked";
    for (const entry of this.select(ids)) entry.state = "published";
    Object.assign(this.live, { scope: this.scope, events });
  }
  private select = (ids?: ReadonlySet<string>) =>
    [...this.fibers].flatMap(([id, e]) => (!ids || ids.has(id) ? [e] : []));
  private observe(scope: Context, id: string): void {
    const off = scope.on("internal/status", (fiber: Fiber, previous: FiberState) => {
      if (fiber.parent !== scope) return;
      const state = states[fiber.state];
      if (state === "disposed") off();
      this.tracer.loggerFor(id).log("plugin.status", { previous: states[previous], state });
    }) as () => void;
  }
  async start({ plugin, caps }: C.AdmittedPlugin): Promise<void> {
    if (this.stopped) return;
    if (this.fibers.has(caps.id)) throw new Error("Duplicate plugin ID");
    const stop = new AbortController();
    const errors: ErrorValue[] = [];
    const { tracer, live, logs: subscribe } = this;
    const scope = this.scope.extend();
    this.observe(scope, caps.id);
    const fiber = scope.plugin({
      inject: [...caps.requires],
      apply: (ctx: Context) => {
        const local = new AbortController();
        ctx.effect(() => local.abort.bind(local));
        const signal = AbortSignal.any([stop.signal, local.signal]);
        const binding = bindEventConsumer(caps.id, signal, phase, this.eventSources);
        return record(() => plugin.setup(contextFor(ctx, entry, binding, tracer, logs, optionalScope)), errors);
      },
    });
    const entry: Entry = { fiber, caps, errors, state: "staging", abort: stop.abort.bind(stop) };
    const logs: PluginContext["logs"] = subscribe && { subscribe: (listener) => subscribe(listener, published) };
    const phase = () => entry.state;
    const published = () => phase() === "published";
    const optionalScope = () => (published() ? live.scope : this.scope);
    this.failed.delete(caps.id);
    this.fibers.set(caps.id, entry);
    await fiber.await().catch(async (error: unknown) => {
      entry.abort();
      await fiber.dispose().finally(() => {
        this.fibers.delete(caps.id);
        this.failed.set(caps.id, snapshot(entry));
      });
      throw error;
    });
  }
  plugins = () => [
    ...[...this.failed.values()].map((item) => ({ ...item, errors: item.errors?.slice() })),
    ...this.select().map(snapshot),
  ];
  active = (id: string) => states[this.fibers.get(id)?.fiber.state ?? 0] === "active";
  has = (name: C.Capability) => this.lookup(name) !== undefined;
  private lookup = (ref: C.Capability) => read(this.scope, C.capability(ref))?.value;
  get<T>(token: ServiceToken<T>): T {
    const value = this.lookup(token);
    if (value === undefined) throw new Error(`Missing service: ${token.name}`);
    return value as T;
  }
  async settle(): Promise<void> {
    do {
      for (const { fiber } of this.fibers.values()) {
        if (this.stopped) return;
        await fiber.await();
      }
    } while (!this.stopped && [...this.fibers.values()].some(({ fiber }) => Boolean(fiber.inertia)));
  }
  ready(): boolean {
    if (this.stopped || !this.fibers.size) return false;
    return this.select().every(
      ({ fiber, caps }) =>
        states[fiber.state] === "active" &&
        [...caps.provide.keys()].every((key) => serviceEntry(this.scope, key)?.value !== undefined),
    );
  }
  halt(ids?: ReadonlySet<string>): void {
    this.stopped = true;
    for (const entry of this.select(ids)) entry.abort();
  }
  async stop(ids?: ReadonlySet<string>): Promise<void> {
    this.halt(ids);
    const dispose = ({ fiber }: Entry) => fiber.dispose();
    const results = await Promise.allSettled(this.select(ids).reverse().map(dispose));
    if (ids) this.fibers.clear();
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }
}
