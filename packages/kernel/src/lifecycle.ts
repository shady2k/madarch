import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { Composition } from "./composition.ts";
import { freezeManifest, validateGraph, type FrozenCaps } from "./capabilities.ts";
export { admitPlugin, admitPlugins, freezeGrants } from "./capabilities.ts";
export type { FrozenCaps, FrozenGrants, HostGrants } from "./capabilities.ts";
type AppliedMap = Map<string, Promise<void>>;
type AppliedStore = Map<string, AppliedMap>;
async function applyMigration(
  migration: NonNullable<Plugin["migrations"]>[number],
  context: PluginContext,
  applied: AppliedMap,
): Promise<void> {
  let run = applied.get(migration.id);
  if (!run) {
    run = Promise.resolve().then(async () => migration.apply({ get: (token) => context.get(token) }));
    applied.set(migration.id, run);
  }
  try {
    await run;
  } catch (error) {
    if (applied.get(migration.id) === run) applied.delete(migration.id);
    throw error;
  }
}
function withMigrations(plugin: Plugin, applied: AppliedMap, stopped: () => boolean): Plugin {
  let attempt: Promise<void> | undefined;
  const migrate = async (context: PluginContext): Promise<void> => {
    const migrations = plugin.migrations ?? [];
    const ids = migrations.map(({ id }) => id);
    if (ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) throw new Error("Invalid migration IDs");
    for (const migration of migrations) {
      if (stopped()) return;
      await applyMigration(migration, context, applied);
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
  start(plugins: readonly Plugin[], applied: AppliedStore = new Map(), caps?: readonly FrozenCaps[]): Promise<void> {
    this.starting ??= this.load(plugins, applied, caps ?? plugins.map(freezeManifest));
    return this.starting;
  }
  private async load(plugins: readonly Plugin[], applied: AppliedStore, caps: readonly FrozenCaps[]): Promise<void> {
    try {
      validateGraph(caps);
      for (const [index, plugin] of plugins.entries()) {
        if (this.stopped) break;
        const cap = caps[index] ?? freezeManifest(plugin);
        const ids = applied.get(cap.id) ?? new Map<string, Promise<void>>();
        applied.set(cap.id, ids);
        await this.composition.start(
          withMigrations(plugin, ids, () => this.stopped),
          cap,
        );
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
