import { Context, type Fiber, type FiberState } from "@deepseek-ai/cordis";
import type { PluginContext, ServiceToken, Disposable } from "@madarch/plugin-api";
import { admitProvide, atLeast, capability, requireCapability, requireMethods } from "./capabilities.ts";
import type { AdmittedPlugin, Capability, FrozenCaps } from "./capabilities.ts";
import { record, tracked } from "./effects.ts";
import type { Observability } from "./observability.ts";
import type { Tracer } from "./tracing.ts";
// Cordis 4.2.1 declares FiberState as a const enum, but does not export it at runtime.
const states = ["pending", "loading", "active", "failed", "disposed", "unloading"] as const;
interface Entry {
  fiber: Fiber;
  caps: FrozenCaps;
  published: boolean;
  errors: unknown[];
  abort: () => void;
}
const serviceEntry = (ctx: Context, key: string) => ctx.get(key) as { version: string; value: unknown } | undefined;
function read(ctx: Context, { key, version }: Pick<ReturnType<typeof capability>, "key" | "version">): unknown {
  const entry = serviceEntry(ctx, key);
  return entry && atLeast(entry.version, version) ? entry.value : undefined;
}
function missing(fiber: Fiber, caps: FrozenCaps): string[] {
  return caps.requires.flatMap((key) => {
    const version = caps.read.get(key) ?? "";
    return read(fiber.ctx, { key, version }) === undefined ? [`${key.slice(0, key.indexOf("@"))}@${version}`] : [];
  });
}
function contextFor(
  ctx: Context,
  caps: FrozenCaps,
  signal: AbortSignal,
  tracing: Tracer,
  logs: PluginContext["logs"],
  optionalScope: () => Context,
  errors: unknown[],
): PluginContext {
  const effect: PluginContext["effect"] = (setup) => tracked((run) => ctx.effect(run), setup, errors);
  return {
    get: <T>(token: ServiceToken<T>): T | undefined => {
      const service = requireCapability(caps, token, "read");
      return read(caps.requires.includes(service.key) ? ctx : optionalScope(), service) as T | undefined;
    },
    provide: <T>(token: ServiceToken<T>, value: T): Disposable => {
      const { key, version } = admitProvide(caps, token, value);
      requireMethods(token, value);
      return effect(() => ctx.provide(key, { version, value: tracing.wrapService(caps.id, token, value) }));
    },
    effect,
    log: tracing.loggerFor(caps.id),
    ...(caps.observeLogs && logs ? { logs } : {}),
    withSpan: <T>(name: string, fn: () => T | Promise<T>): Promise<T> =>
      tracing.withSpan(name, fn, { plugin: caps.id }),
    signal,
  };
}
function snapshot({ fiber, caps, errors }: Entry) {
  return {
    id: caps.id,
    state: states[fiber.state],
    missingRequires: states[fiber.state] === "pending" ? missing(fiber, caps) : undefined,
    errors: errors.length ? [...errors] : undefined,
  };
}
export class Composition {
  private readonly fibers = new Map<string, Entry>();
  private readonly failed = new Map<string, ReturnType<typeof snapshot>>();
  private stopped = false;
  private readonly scope: Context;
  constructor(
    readonly tracer: Tracer,
    private readonly logs?: Observability["subscribeWhen"],
    private readonly base = new Context(),
    private readonly labels = new Map<string, symbol>(),
    private readonly live = { scope: base },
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
  publish(ids?: ReadonlySet<string>, previous?: Composition): void {
    for (const entry of previous?.select(ids) ?? []) entry.published = false;
    for (const entry of this.select(ids)) entry.published = true;
    this.live.scope = this.scope;
  }
  private select(ids?: ReadonlySet<string>): Entry[] {
    return [...this.fibers].flatMap(([id, entry]) => (!ids || ids.has(id) ? [entry] : []));
  }
  private observe(scope: Context, id: string): void {
    const off = scope.on("internal/status", (fiber: Fiber, previous: FiberState) => {
      if (fiber.parent !== scope) return;
      const state = states[fiber.state];
      if (state === "disposed") off();
      this.tracer.loggerFor(id).log("plugin.status", { previous: states[previous], state });
    }) as () => void;
  }
  async start({ plugin, caps }: AdmittedPlugin): Promise<void> {
    if (this.stopped) return;
    if (this.fibers.has(caps.id)) throw new Error("Duplicate plugin ID");
    const stop = new AbortController();
    const errors: unknown[] = [];
    const { tracer, live, scope: staged, logs: subscribe } = this;
    const scope = staged.extend();
    this.observe(scope, caps.id);
    const fiber = scope.plugin({
      inject: [...caps.requires],
      apply: (ctx: Context) => {
        const local = new AbortController();
        ctx.effect(() => local.abort.bind(local));
        const signal = AbortSignal.any([stop.signal, local.signal]);
        return record(() => plugin.setup(contextFor(ctx, caps, signal, tracer, logs, optionalScope, errors)), errors);
      },
    });
    const entry = { fiber, caps, errors, published: false, abort: stop.abort.bind(stop) };
    const logs: PluginContext["logs"] = subscribe && {
      subscribe: (listener) => subscribe(listener, () => entry.published),
    };
    const optionalScope = () => (entry.published ? live.scope : staged);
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
  plugins() {
    return [
      ...[...this.failed.values()].map((item) => ({ ...item, errors: item.errors?.slice() })),
      ...this.select().map(snapshot),
    ];
  }
  has = (name: Capability): boolean => read(this.scope, capability(name)) !== undefined;
  get<T>(token: ServiceToken<T>): T {
    const value = read(this.scope, capability(token)) as T | undefined;
    if (value === undefined) throw new Error(`Missing service: ${token.name}`);
    return value;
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
    const dispose = async ({ fiber }: Entry) => fiber.dispose();
    const results = await Promise.allSettled(this.select(ids).reverse().map(dispose));
    if (ids) this.fibers.clear();
    for (const result of results) if (result.status === "rejected") throw result.reason as unknown;
  }
}
