import type { Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import { Composition } from "./composition.ts";
import { validateGraph, type AdmittedPlugin } from "./capabilities.ts";
import type { Tracer } from "./tracing.ts";
export { admitPlugin, admitPlugins, freezeGrants, manifestChecksum } from "./capabilities.ts";
export type { AdmittedPlugin, FrozenGrants, HostGrants } from "./capabilities.ts";
type AppliedMap = Map<string, Promise<void>>;
type AppliedStore = Map<string, AppliedMap>;
async function applyMigration(
  migration: NonNullable<Plugin["migrations"]>[number],
  context: PluginContext,
  applied: AppliedMap,
): Promise<void> {
  let run = applied.get(migration.id);
  if (!run) {
    const scope: Pick<PluginContext, "get" | "signal" | "log" | "withSpan"> = {
      get: (token) => context.get(token),
      signal: context.signal,
      log: context.log,
      withSpan: (name, fn) => context.withSpan(name, fn),
    };
    run = Promise.resolve().then(async () => migration.apply(scope));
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
    if (migrations.some(({ checksum }) => !checksum.trim())) throw new Error("Invalid migration checksum");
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
  private readonly composition: Composition;
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;
  constructor(tracing?: Tracer) {
    this.composition = new Composition(tracing);
  }
  start(plugins: readonly AdmittedPlugin[], applied: AppliedStore = new Map()): Promise<void> {
    this.starting ??= this.load(plugins, applied);
    return this.starting;
  }
  private async load(plugins: readonly AdmittedPlugin[], applied: AppliedStore): Promise<void> {
    try {
      validateGraph(plugins);
      for (const { plugin, caps } of plugins) {
        if (this.stopped) break;
        const ids = applied.get(caps.id) ?? new Map<string, Promise<void>>();
        applied.set(caps.id, ids);
        await this.composition.start({ plugin: withMigrations(plugin, ids, () => this.stopped), caps });
      }
      if (!this.stopped) await this.composition.settle();
    } catch (error) {
      await this.composition.stop();
      throw error;
    }
  }
  has(name: string): boolean {
    return this.composition.has(name);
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
