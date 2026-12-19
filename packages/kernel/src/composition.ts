import { Context } from "@deepseek-ai/cordis";
import type { Plugin, PluginContext, ServiceToken, Disposable } from "@madarch/plugin-api";
import { freezeManifest, requireCapability, type FrozenCaps } from "./capabilities.ts";
type Fiber = ReturnType<Context["plugin"]>;
interface Entry {
  fiber: Fiber;
  cleanup?: Promise<void>;
  active: boolean;
  provides: readonly string[];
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
function contextFor(ctx: Context, caps: FrozenCaps): PluginContext {
  return {
    get: <T>(token: ServiceToken<T>): T | undefined => {
      requireCapability(caps, token.name, "read");
      return ctx.get(token.name) as T | undefined;
    },
    provide: <T>(token: ServiceToken<T>, value: T): Disposable => {
      requireCapability(caps, token.name, "provide");
      return tracked(ctx, () => ctx.provide(token.name, value));
    },
    effect: (setup): Disposable => tracked(ctx, setup),
  };
}
export class Composition {
  private readonly root = new Context();
  private readonly fibers = new Map<string, Entry>();
  private readonly operations = new Map<string, Promise<void>>();
  private stopped = false;
  private dispose(entry: Entry): Promise<void> {
    entry.cleanup ??= Promise.resolve(entry.fiber.dispose());
    return entry.cleanup;
  }
  start(plugin: Plugin, caps: FrozenCaps = freezeManifest(plugin)): Promise<void> {
    const id = caps.id;
    const previous = this.operations.get(id) ?? Promise.resolve();
    const operation = previous
      .catch(() => {})
      .then(async () => {
        if (this.stopped) return;
        if (this.fibers.has(id)) throw new Error("Duplicate plugin ID");
        let active = false;
        const fiber = this.root.plugin({
          inject: [...caps.requires],
          apply: async (ctx: Context) => {
            await plugin.setup(contextFor(ctx, caps));
            ctx.effect(() => () => {
              active = false;
            });
            active = !this.stopped;
          },
        });
        this.fibers.set(id, {
          fiber,
          provides: [...caps.provide],
          get active() {
            return active;
          },
        });
        await fiber.await().catch(async (error: unknown) => this.failed(id, fiber, error));
      });
    this.operations.set(id, operation);
    void operation.then(
      () => {
        this.forget(id, operation);
      },
      () => {
        this.forget(id, operation);
      },
    );
    return operation;
  }
  private async failed(id: string, fiber: Entry["fiber"], error: unknown): Promise<never> {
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
  get<T>(token: ServiceToken<T>): T {
    const value = this.root.get(token.name) as T | undefined;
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
        ({ active, provides }) => active && provides.every((name) => this.root.get(name) !== undefined),
      )
    );
  }
  halt(): void {
    this.stopped = true;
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
