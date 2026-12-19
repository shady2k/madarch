import { Context } from "@deepseek-ai/cordis";
import type { Plugin, PluginContext, ServiceToken, Disposable } from "@madarch/plugin-api";
import { requireCapability } from "./capabilities.ts";

export class Composition {
  private readonly root = new Context();
  private readonly fibers = new Map<string, { dispose: () => Promise<void> }>();

  async start(plugin: Plugin): Promise<void> {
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
          effect: (setup): Disposable => ctx.effect(setup),
        };
        await plugin.setup(api);
      },
    });
    this.fibers.set(plugin.manifest.id, fiber);
    await fiber.await();
  }

  async stop(): Promise<void> {
    const fibers = [...this.fibers.values()].reverse();
    this.fibers.clear();
    const results = await Promise.allSettled(fibers.map(async (fiber) => fiber.dispose()));
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason as unknown;
  }
}
