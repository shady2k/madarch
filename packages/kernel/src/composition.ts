import { Context } from "@deepseek-ai/cordis";
import type { Plugin, PluginContext, ServiceToken, Disposable } from "@madarch/plugin-api";
import { requireCapability } from "./capabilities.ts";

type Fiber = ReturnType<Context["plugin"]>;
interface Entry {
  fiber: Fiber;
  cleanup?: Promise<void>;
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

  start(plugin: Plugin): Promise<void> {
    const id = plugin.manifest.id;
    const previous = this.operations.get(id) ?? Promise.resolve();
    const operation = previous.then(async () => {
      if (this.stopped) return;
      const old = this.fibers.get(id);
      if (old) await this.dispose(old);
      if (this.isStopped()) return;
      const fiber = this.root.plugin({
        inject: [...plugin.manifest.requires],
        apply: async (ctx: Context) => {
          const api: PluginContext = {
            get: <T>(token: ServiceToken<T>): T | undefined => {
              requireCapability(plugin.manifest, token.name, "read");
              return ctx.get(token.name) as T | undefined;
            },
            provide: <T>(token: ServiceToken<T>, value: T): Disposable => {
              requireCapability(plugin.manifest, token.name, "provide");
              return ctx.provide(token.name, value);
            },
            effect: (setup): Disposable => {
              const dispose = ctx.effect(setup);
              let cleanup: Promise<void> | undefined;
              return () => (cleanup ??= Promise.resolve(dispose()));
            },
          };
          await plugin.setup(api);
        },
      });
      this.fibers.set(id, { fiber });
      await fiber.await();
    });
    this.operations.set(id, operation);
    return operation;
  }

  private isStopped(): boolean {
    return this.stopped;
  }

  ready(): boolean {
    return this.fibers.size > 0 && [...this.fibers.values()].every(({ fiber }) => String(fiber.state) === "2");
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled(this.operations.values());
    const fibers = [...this.fibers.values()].reverse();
    const results = await Promise.allSettled(fibers.map(async (entry) => this.dispose(entry)));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason as unknown;
  }
}
