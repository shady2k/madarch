import { manifestEvents, type ManifestEvent } from "@madarch/contract-queue";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import {
  Lifecycle,
  admitPlugin,
  admitPlugins,
  manifestChecksum,
  validatedMigrations,
  validateGraph,
  type AdmittedPlugin,
  type Capability,
  type FrozenGrants,
} from "./lifecycle.ts";
import type { Observability } from "./observability.ts";
import type { Tracer } from "./tracing.ts";
export type AdmissionValidator = (ids: readonly string[]) => void;

interface Generation {
  lifecycle: Lifecycle;
  plugins: readonly AdmittedPlugin[];
  events: readonly ManifestEvent[];
  plans: Map<string, string>;
  users: number;
  published?: boolean;
  drained?: () => void;
}
function createGen(lifecycle: Lifecycle, plugins: readonly AdmittedPlugin[]): Generation {
  const result = new Map<string, string>();
  for (const { plugin, caps } of plugins) {
    if (result.has(caps.id)) throw new Error("Duplicate plugin ID");
    result.set(caps.id, JSON.stringify(validatedMigrations(plugin).map(({ id, checksum }) => [id, checksum])));
  }
  return { lifecycle, plugins, events: manifestEvents(plugins.map((p) => p.manifest)), plans: result, users: 0 };
}
function stagedPlugins(plugins: readonly AdmittedPlugin[], target: AdmittedPlugin, restore: boolean): Set<string> {
  const affected = new Set([target.caps.id]),
    services = new Set(target.caps.provide.keys());
  let size: number;
  do {
    size = affected.size;
    for (const { caps } of plugins) {
      if (affected.has(caps.id) || !caps.requires.some((key) => services.has(key))) continue;
      if (!restore) throw new Error(`Cannot replace ${target.caps.id}: required consumer ${caps.id}`);
      affected.add(caps.id);
      for (const key of caps.provide.keys()) services.add(key);
    }
  } while (size !== affected.size);
  return affected;
}
export class Activation {
  private current: Generation | undefined;
  private candidate: Generation | undefined;
  private retiring: Generation | undefined;
  private pending: Promise<void> = Promise.resolve();
  private readonly applied = new Map<string, Map<string, Promise<void>>>();
  private closed = false;
  private logReady = false;
  private stopping: Promise<void> | undefined;
  private starting: Promise<void> | undefined;
  constructor(
    private readonly cleanupFailed: () => void,
    private readonly tracing: Tracer,
    private readonly subscribeWhen: Observability["subscribeWhen"],
    private readonly grants?: FrozenGrants,
    private readonly validators: readonly AdmissionValidator[] = [],
  ) {}
  start(plugins: readonly Plugin[]): Promise<void> {
    return (this.starting ??= this.load(plugins));
  }
  private async load(plugins: readonly Plugin[]): Promise<void> {
    if (this.closed) throw new Error("Kernel is stopped");
    const admitted = admitPlugins(plugins, this.grants);
    this.validateSelection(admitted.map(({ caps }) => caps.id));
    const logs: Observability["subscribeWhen"] = (l, active) =>
      this.subscribeWhen(l, () => !this.closed && this.logReady && active());
    const lifecycle = new Lifecycle(this.tracing, logs);
    const generation = (this.current = createGen(lifecycle, admitted));
    await lifecycle.start(admitted, this.applied, generation.events);
    lifecycle.publish(this.events);
    [generation.published, this.logReady] = [true, lifecycle.ready()];
    this.tracing.loggerFor("kernel").log("kernel.plugins-published");
  }
  validateSelection(ids: Iterable<string>): void {
    const snapshot = Object.freeze([...new Set(ids)]);
    for (const validate of this.validators) validate(snapshot);
  }
  ready(): boolean {
    const ready = !this.closed && (this.current?.lifecycle.ready() ?? false);
    if (ready && this.current?.published) this.logReady = true;
    return ready;
  }
  plugins(view?: "candidate") {
    return (view === "candidate" ? this.candidate : this.current)?.lifecycle.plugins() ?? [];
  }
  manifests = () => (this.current?.published && !this.closed ? this.current.plugins.map((p) => p.manifest) : []);
  events = () =>
    this.current?.published && !this.closed ? this.current.lifecycle.visibleEvents(this.current.events) : [];
  hasService = (name: Capability) => !this.closed && Boolean(this.current?.lifecycle.has(name));
  async use<T, R>(token: ServiceToken<T>, operation: (service: T) => R | Promise<R>): Promise<R> {
    const generation = this.readyGeneration();
    generation.users++;
    try {
      const service = generation.lifecycle.get(token);
      return await this.tracing.withSpan(`use:${token.name}`, () => operation(service), { service: token.name });
    } finally {
      generation.users--;
      if (!generation.users) generation.drained?.();
    }
  }
  admit(plugin: Plugin): AdmittedPlugin {
    return admitPlugin(plugin, this.grants);
  }
  private enqueue(work: () => Promise<void>): Promise<void> {
    const operation = this.pending.then(work);
    this.pending = operation.catch(() => {});
    return operation;
  }
  replace(plugin: Plugin): Promise<void> {
    return this.enqueue(() => this.switch(() => this.admit(plugin), false));
  }
  recoverReplace(incoming: AdmittedPlugin): Promise<void> {
    return this.enqueue(() => this.switch(() => incoming, true));
  }
  private readyGeneration(recovery = false): Generation {
    const current = this.current;
    if (this.closed || !current || (!recovery && !this.ready())) throw new Error("Kernel is not ready");
    return current;
  }
  private async switch(resolve: () => AdmittedPlugin, recovery: boolean): Promise<void> {
    await this.starting;
    const old = this.readyGeneration(recovery);
    const incoming = resolve();
    const plugins = old.plugins.map((item) => (item.caps.id === incoming.caps.id ? incoming : item));
    this.verifyPlugins(old, incoming, plugins);
    validateGraph(plugins);
    this.validateSelection(plugins.map(({ caps }) => caps.id));
    const affected = stagedPlugins(plugins, incoming, recovery && !old.lifecycle.ready());
    const candidate = createGen(old.lifecycle.fork(affected), plugins);
    for (const [id, plan] of candidate.plans)
      if (plan !== old.plans.get(id)) throw new Error("Incompatible migrations");
    this.candidate = candidate;
    try {
      await candidate.lifecycle.start(
        plugins.filter(({ caps }) => affected.has(caps.id)),
        this.applied,
        candidate.events,
      );
      if (!candidate.lifecycle.ready() || this.closed) throw new Error("Candidate is not ready");
    } catch (error) {
      await candidate.lifecycle.stop();
      throw error;
    } finally {
      this.candidate = undefined;
    }
    candidate.lifecycle.publish(this.events, old.lifecycle);
    [candidate.published, this.current, this.logReady, this.retiring] = [true, candidate, true, old];
    this.tracing.loggerFor("kernel").log("kernel.plugins-published");
    await this.drain(old)
      .catch(this.cleanupFailed)
      .finally(() => (this.retiring = undefined));
  }
  private verifyPlugins(old: Generation, incoming: AdmittedPlugin, plugins: readonly AdmittedPlugin[]): void {
    const prev = old.plugins.find(({ caps }) => caps.id === incoming.caps.id);
    if (!prev) throw new Error("Unknown plugin");
    const { provide } = prev.caps;
    if (
      provide.size !== incoming.caps.provide.size ||
      [...provide].some(([k, v]) => incoming.caps.provide.get(k) !== v)
    )
      throw new Error("Incompatible provides");
    for (const { plugin, caps } of plugins)
      if (manifestChecksum(plugin.manifest) !== caps.checksum)
        throw new Error(`Manifest checksum mismatch: ${caps.id}`);
  }
  private async drain(generation: Generation): Promise<void> {
    if (generation.users) await new Promise<void>((resolve) => (generation.drained = resolve));
    await generation.lifecycle.stop();
  }
  stop(): Promise<void> {
    this.closed = true;
    for (const g of [this.current, this.candidate, this.retiring]) g?.lifecycle.halt();
    return (this.stopping ??= this.finish());
  }
  private async finish(): Promise<void> {
    await Promise.allSettled([this.starting]);
    await this.pending;
    if (this.current) await this.drain(this.current);
  }
}
