import { Context } from "@deepseek-ai/cordis";
import type { PluginContext, ServiceToken, Disposable } from "@madarch/plugin-api";
import {
  atLeast,
  capability,
  requireCapability,
  type AdmittedPlugin,
  type FrozenCaps,
  type Capability,
} from "./capabilities.ts";
import type { Observability } from "./observability.ts";
import type { Tracer } from "./tracing.ts";
type Fiber = ReturnType<Context["plugin"]>;
interface Entry {
  fiber: Fiber;
  state: { active: boolean; published: boolean };
  provides: readonly string[];
  abort: () => void;
}
function tracked(ctx: Context, setup: Parameters<PluginContext["effect"]>[0]): Disposable {
  let cleanup: Promise<void> | undefined;
  let requested: Promise<void> | undefined;
  const wrap =
    (release: Disposable): Disposable =>
    () =>
      (cleanup ??= Promise.resolve(release()));
  const dispose = ctx.effect(() => {
    const result = setup();
    return result instanceof Promise ? result.then(wrap) : wrap(result);
  });
  return () => (requested ??= Promise.resolve(dispose()).then(() => cleanup));
}
const serviceEntry = (ctx: Context, key: string) => ctx.get(key) as { version: string; value: unknown } | undefined;
function read(ctx: Context, { key, version }: ReturnType<typeof capability>): unknown {
  const entry = serviceEntry(ctx, key);
  return entry && atLeast(entry.version, version) ? entry.value : undefined;
}
function contextFor(
  ctx: Context,
  caps: FrozenCaps,
  signal: AbortSignal,
  tracing: Tracer,
  logs: PluginContext["logs"],
  optionalScope: () => Context,
): PluginContext {
  return {
    get: <T>(token: ServiceToken<T>): T | undefined => {
      const service = requireCapability(caps, token, "read");
      return read(caps.requires.includes(service.key) ? ctx : optionalScope(), service) as T | undefined;
    },
    provide: <T>(token: ServiceToken<T>, value: T): Disposable => {
      const { name, key, version } = requireCapability(caps, token, "provide");
      const wrapped = tracing.wrapService(caps.id, name, value);
      return tracked(ctx, () => ctx.provide(key, { version, value: wrapped }));
    },
    effect: (setup): Disposable => tracked(ctx, setup),
    log: tracing.loggerFor(caps.id),
    ...(caps.observeLogs && logs ? { logs } : {}),
    withSpan: <T>(name: string, fn: () => T | Promise<T>): Promise<T> =>
      tracing.withSpan(name, fn, { plugin: caps.id }),
    signal,
  };
}
export class Composition {
  private readonly fibers = new Map<string, Entry>();
  private stopped = false;
  constructor(
    readonly tracer: Tracer,
    private readonly logs?: Observability["subscribeWhen"],
    private readonly base = new Context(),
    private readonly labels = new Map<string, symbol>(),
    private readonly live = { scope: base },
  ) {
    this.scope = [...labels].reduce((ctx, [key, label]) => ctx.isolate(key, label), base);
  }
  private readonly scope: Context;
  fork(ids: ReadonlySet<string>): Composition {
    // Only staged providers get new Cordis slots; unchanged injections keep their identity.
    const labels = new Map(this.labels);
    for (const [id, entry] of this.fibers)
      if (ids.has(id)) for (const key of entry.provides) labels.set(key, Symbol(key));
    const next = new Composition(this.tracer, this.logs, this.base, labels, this.live);
    for (const [id, entry] of this.fibers) if (!ids.has(id)) next.fibers.set(id, entry);
    return next;
  }
  publish(ids?: ReadonlySet<string>, previous?: Composition): void {
    previous?.markPublished(false, ids);
    this.markPublished(true, ids);
    this.live.scope = this.scope;
  }
  private select(ids?: ReadonlySet<string>): Entry[] {
    return [...this.fibers].flatMap(([id, entry]) => (!ids || ids.has(id) ? [entry] : []));
  }
  private markPublished(published: boolean, ids?: ReadonlySet<string>): void {
    for (const { state } of this.select(ids)) state.published = published;
  }
  async start({ plugin, caps }: AdmittedPlugin): Promise<void> {
    const { id } = caps;
    if (this.stopped) return;
    if (this.fibers.has(id)) throw new Error("Duplicate plugin ID");
    const state = { active: false, published: false, halted: false, controller: new AbortController() };
    const subscribe = this.logs;
    const logs: PluginContext["logs"] = subscribe && {
      subscribe: (listener) => subscribe(listener, () => state.published),
    };
    // Optional consumers read the published slots without remounting.
    const optionalScope = () => (state.published ? this.live.scope : this.scope);
    const fiber = this.scope.plugin({
      inject: [...caps.requires],
      apply: async (ctx: Context) => {
        const local = new AbortController();
        state.controller = local;
        if (state.halted) local.abort();
        await plugin.setup(contextFor(ctx, caps, local.signal, this.tracer, logs, optionalScope));
        ctx.effect(() => () => {
          state.active = false;
          local.abort();
        });
        state.active = !state.halted;
      },
    });
    const abort = () => {
      state.halted = true;
      state.controller.abort();
    };
    this.fibers.set(id, { fiber, state, provides: [...caps.provide.keys()], abort });
    await fiber.await().catch(async (error: unknown) => {
      abort();
      try {
        await fiber.dispose();
      } finally {
        this.fibers.delete(id);
      }
      throw error;
    });
  }
  has(name: Capability): boolean {
    return read(this.scope, capability(name)) !== undefined;
  }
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
    return (
      !this.stopped &&
      this.fibers.size > 0 &&
      [...this.fibers.values()].every(
        ({ state, provides }) =>
          state.active && provides.every((name) => serviceEntry(this.scope, name)?.value !== undefined),
      )
    );
  }
  halt(ids?: ReadonlySet<string>): void {
    this.stopped = true;
    for (const entry of this.select(ids)) entry.abort();
  }
  async stop(ids?: ReadonlySet<string>): Promise<void> {
    this.halt(ids);
    const fibers = this.select(ids).reverse();
    const results = await Promise.allSettled(fibers.map(async ({ fiber }) => fiber.dispose()));
    this.fibers.clear();
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason as unknown;
  }
}
