import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { Composition } from "./composition.ts";
import { validateGraph } from "./capabilities.ts";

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

  start(plugins: readonly Plugin[], migrated = false): Promise<void> {
    this.starting ??= this.load(plugins, migrated);
    return this.starting;
  }

  private async load(plugins: readonly Plugin[], migrated: boolean): Promise<void> {
    try {
      validateGraph(plugins);
      for (const plugin of plugins) {
        if (this.stopped) break;
        await this.composition.start(migrated ? plugin : withMigrations(plugin));
      }
      await this.composition.settle();
    } catch (error) {
      await this.composition.stop();
      throw error;
    }
  }

  get<T>(token: ServiceToken<T>): T {
    return this.composition.get(token);
  }

  ready(): boolean {
    return this.composition.ready();
  }

  halt(): void {
    this.stopped = true;
  }

  stop(): Promise<void> {
    this.halt();
    this.stopping ??= this.finish();
    return this.stopping;
  }

  private async finish(): Promise<void> {
    await Promise.allSettled([this.starting]);
    await this.composition.stop();
  }
}
