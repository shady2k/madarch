import { visibleEvents, type ManifestEvent } from "@madarch/contract-queue";
import type { Migration, Plugin, PluginContext, ServiceToken } from "@madarch/plugin-api";
import type { Observability } from "./observability.ts";
import type { Tracer } from "./tracing.ts";
import { Composition } from "./composition.ts";
import { incompatible, type AdmittedPlugin, type Capability, type FrozenCaps } from "./capabilities.ts";
export { admitPlugin, admitPlugins, freezeGrants, manifestChecksum } from "./capabilities.ts";
export type { AdmittedPlugin, Capability, FrozenGrants, HostGrants } from "./capabilities.ts";
type AppliedMap = Map<string, Promise<void>>;
type AppliedStore = Map<string, AppliedMap>;
export function validatedMigrations(plugin: Plugin): readonly Migration[] {
  const migrations = plugin.migrations ?? [];
  const ids = migrations.map(({ id }) => id);
  if (ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) throw new Error("Invalid migration IDs");
  if (migrations.some(({ checksum }) => !checksum.trim())) throw new Error("Invalid migration checksum");
  return migrations;
}
function applyMigration(migration: Migration, context: PluginContext, applied: AppliedMap) {
  const { id } = migration;
  const { get, signal, log, withSpan } = context;
  const run = applied.get(id) ?? Promise.resolve().then(async () => migration.apply({ get, signal, log, withSpan }));
  applied.set(id, run);
  return run.catch((error: unknown) => {
    if (applied.get(id) === run) applied.delete(id);
    throw error;
  });
}
export function validateGraph(plugins: readonly AdmittedPlugin[]): void {
  const providers = new Map<string, FrozenCaps>();
  for (const { caps } of plugins)
    for (const key of caps.provide.keys()) {
      if (providers.has(key)) throw new Error(`Duplicate service: ${key}`);
      providers.set(key, caps);
    }
  const visited = new Map<FrozenCaps, "visiting" | "visited">();
  const visit = (caps: FrozenCaps): void => {
    if (visited.get(caps) === "visiting") throw new Error("Dependency cycle");
    if (visited.has(caps)) return;
    visited.set(caps, "visiting");
    for (const [key, minimum] of caps.read) {
      const provider = providers.get(key);
      const version = provider?.provide.get(key);
      if (incompatible(providers.keys(), key, minimum, version)) {
        if (caps.requires.includes(key)) throw new Error(`Incompatible service: ${key} requires ${minimum}`);
        continue;
      }
      if (provider) visit(provider);
    }
    visited.set(caps, "visited");
  };
  for (const { caps } of plugins) visit(caps);
}
function withMigrations(plugin: Plugin, applied: AppliedMap): Plugin {
  let attempt: Promise<void> | undefined;
  const migrate = async (context: PluginContext): Promise<void> => {
    for (const migration of validatedMigrations(plugin)) {
      if (context.signal.aborted) break;
      await applyMigration(migration, context, applied);
    }
  };
  return {
    ...plugin,
    async setup(context) {
      await (attempt ??= migrate(context));
      if (!context.signal.aborted) await plugin.setup(context);
    },
  };
}
export class Lifecycle {
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  constructor(
    tracing: Tracer,
    logs?: Observability["subscribeWhen"],
    private readonly composition = new Composition(tracing, logs),
    private stoppingIds?: ReadonlySet<string>,
  ) {}
  fork(ids: ReadonlySet<string>): Lifecycle {
    return new Lifecycle(this.composition.tracer, undefined, this.composition.fork(ids), ids);
  }
  publish(events: () => readonly ManifestEvent[], previous?: Lifecycle): void {
    if (previous) previous.stoppingIds = this.stoppingIds;
    this.composition.publish(events, this.stoppingIds, previous?.composition);
    this.stoppingIds = undefined;
  }
  start(
    plugins: readonly AdmittedPlugin[],
    applied: AppliedStore = new Map(),
    events: readonly ManifestEvent[] = [],
  ): Promise<void> {
    return (this.starting ??= this.load(plugins, applied, events));
  }
  private async load(plugins: readonly AdmittedPlugin[], applied: AppliedStore, events: readonly ManifestEvent[]) {
    this.composition.stagedEvents = events;
    try {
      if (!this.stoppingIds) validateGraph(plugins);
      for (const { plugin, manifest, caps } of plugins) {
        const ids = applied.get(caps.id) ?? new Map<string, Promise<void>>();
        applied.set(caps.id, ids);
        await this.composition.start({ plugin: withMigrations(plugin, ids), manifest, caps });
      }
      await this.composition.settle();
    } catch (error) {
      await this.composition.stop(this.stoppingIds);
      throw error;
    }
  }
  visibleEvents = (events: readonly ManifestEvent[]) => visibleEvents(events, this.composition.active);
  has = (name: Capability) => this.composition.has(name);
  get<T>(token: ServiceToken<T>): T {
    return this.composition.get(token);
  }
  ready = () => this.composition.ready();
  plugins = () => this.composition.plugins();
  halt = () => {
    this.composition.halt(this.stoppingIds);
  };
  stop(): Promise<void> {
    this.halt();
    return (this.stopping ??= Promise.allSettled([this.starting]).then(() => this.composition.stop(this.stoppingIds)));
  }
}
