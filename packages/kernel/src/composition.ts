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
import type { Tracer } from "./tracing.ts";
type Fiber = ReturnType<Context["plugin"]>;
interface Entry {
  fiber: Fiber;
  cleanup?: Promise<void>;
  active: boolean;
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
): PluginContext {
  return {
    get: <T>(token: ServiceToken<T>): T | undefined => {
      return read(ctx, requireCapability(caps, token, "read")) as T | undefined;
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
  private readonly root = new Context();
  private readonly fibers = new Map<string, Entry>();
  private readonly operations = new Map<string, Promise<void>>();
  private stopped = false;
  constructor(
    private readonly tracing: Tracer,
    private readonly logs?: PluginContext["logs"],
  ) {}
  private dispose(entry: Entry): Promise<void> {
    entry.abort();
    entry.cleanup ??= Promise.resolve(entry.fiber.dispose());
    return entry.cleanup;
  }
  start({ plugin, caps }: AdmittedPlugin): Promise<void> {
    const id = caps.id;
    const previous = this.operations.get(id) ?? Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => this.mount(id, plugin, caps));
    this.operations.set(id, operation);
    const forget = this.forget.bind(this, id, operation);
    void operation.then(forget, forget);
    return operation;
  }
  private async mount(id: string, plugin: AdmittedPlugin["plugin"], caps: FrozenCaps): Promise<void> {
    if (this.stopped) return;
    if (this.fibers.has(id)) throw new Error("Duplicate plugin ID");
    let active = false;
    let controller = new AbortController();
    const fiber = this.root.plugin({
      inject: [...caps.requires],
      apply: async (ctx: Context) => {
        const local = new AbortController();
        controller = local;
        if (this.stopped) local.abort();
        await plugin.setup(contextFor(ctx, caps, local.signal, this.tracing, this.logs));
        ctx.effect(() => () => {
          active = false;
          local.abort();
        });
        active = !this.stopped;
      },
    });
    this.fibers.set(id, {
      fiber,
      provides: [...caps.provide.keys()],
      abort: () => {
        controller.abort();
      },
      get active() {
        return active;
      },
    });
    await fiber.await().catch(async (error: unknown) => this.failed(id, fiber, controller, error));
  }
  private async failed(id: string, fiber: Entry["fiber"], controller: AbortController, error: unknown): Promise<never> {
    controller.abort();
    try {
      await fiber.dispose();
    } finally {
      this.fibers.delete(id);
    }
    throw error;
  }
  private forget(id: string, operation: Promise<void>): void {
    if (this.operations.get(id) === operation) this.operations.delete(id);
  }
  has(name: Capability): boolean {
    return read(this.root, capability(name)) !== undefined;
  }
  get<T>(token: ServiceToken<T>): T {
    const value = read(this.root, capability(token)) as T | undefined;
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
      !this.operations.size &&
      this.fibers.size > 0 &&
      [...this.fibers.values()].every(
        ({ active, provides }) =>
          active && provides.every((name) => serviceEntry(this.root, name)?.value !== undefined),
      )
    );
  }
  halt(): void {
    this.stopped = true;
    for (const entry of this.fibers.values()) entry.abort();
  }
  async stop(): Promise<void> {
    this.halt();
    await Promise.allSettled(this.operations.values());
    const fibers = [...this.fibers.values()].reverse();
    const results = await Promise.allSettled(fibers.map(async (entry) => this.dispose(entry)));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason as unknown;
  }
}
