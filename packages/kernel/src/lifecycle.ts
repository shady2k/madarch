import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { Composition } from "./composition.ts";
import { validateGraph } from "./capabilities.ts";

function withMigrations(plugin: Plugin, applied: Set<string>, stopped: () => boolean): Plugin {
  let attempt: Promise<void> | undefined;
  const migrate = async (context: PluginContext): Promise<void> => {
    const migrations = plugin.migrations ?? [];
    const ids = migrations.map(({ id }) => id);
    if (ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) throw new Error("Invalid migration IDs");
    for (const migration of migrations) {
      if (stopped()) return;
      if (applied.has(migration.id)) continue;
      await migration.apply({ get: (token) => context.get(token) });
      applied.add(migration.id);
    }
  };
  return {
    ...plugin,
    async setup(context) {
      await (attempt ??= migrate(context));
      if (!stopped()) await plugin.setup(context);
    },
  };
}

export class Lifecycle {
  private readonly composition = new Composition();
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;

  start(plugins: readonly Plugin[], applied = new Map<string, Set<string>>()): Promise<void> {
    this.starting ??= this.load(plugins, applied);
    return this.starting;
  }

  private async load(plugins: readonly Plugin[], applied: Map<string, Set<string>>): Promise<void> {
    try {
      validateGraph(plugins);
      for (const plugin of plugins) {
        if (this.stopped) break;
        const ids = applied.get(plugin.manifest.id) ?? new Set<string>();
        applied.set(plugin.manifest.id, ids);
        await this.composition.start(withMigrations(plugin, ids, () => this.stopped));
      }
      if (!this.stopped) await this.composition.settle();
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
    this.composition.halt();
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
