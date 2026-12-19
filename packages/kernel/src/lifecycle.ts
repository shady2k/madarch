import type { Plugin, PluginContext } from "@madarch/plugin-api";
import { Composition } from "./composition.ts";

function withMigrations(plugin: Plugin): Plugin {
  let attempt: Promise<void> | undefined;
  const migrate = async (context: PluginContext): Promise<void> => {
    const migrations = plugin.migrations ?? [];
    const ids = migrations.map(({ id }) => id);
    if (ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) throw new Error("Invalid migration IDs");
    for (const migration of migrations) await migration.apply({ get: (token) => context.get(token) });
  };
  return {
    ...plugin,
    async setup(context) {
      await (attempt ??= migrate(context));
      await plugin.setup(context);
    },
  };
}

export class Lifecycle {
  private readonly composition = new Composition();
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;

  start(plugins: readonly Plugin[]): Promise<void> {
    this.starting ??= this.load(plugins);
    return this.starting;
  }

  private async load(plugins: readonly Plugin[]): Promise<void> {
    try {
      for (const plugin of plugins) {
        if (this.stopped) break;
        await this.composition.start(withMigrations(plugin));
      }
      await this.composition.settle();
    } catch (error) {
      await this.composition.stop();
      throw error;
    }
  }

  ready(): boolean {
    return this.composition.ready();
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.stopping ??= this.finish();
    return this.stopping;
  }

  private async finish(): Promise<void> {
    await Promise.allSettled([this.starting]);
    await this.composition.stop();
  }
}
