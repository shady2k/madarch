import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import {
  Lifecycle,
  admitPlugin,
  admitPlugins,
  manifestChecksum,
  type AdmittedPlugin,
  type FrozenGrants,
} from "./lifecycle.ts";
import type { Tracer } from "./tracing.ts";

type MigrationPlan = readonly [string, string][];
interface Generation {
  lifecycle: Lifecycle;
  plugins: readonly AdmittedPlugin[];
  plans: Map<string, MigrationPlan>;
  users: number;
  drained?: () => void;
}

function plans(plugins: readonly AdmittedPlugin[]): Map<string, MigrationPlan> {
  const result = new Map<string, MigrationPlan>();
  for (const { plugin, caps } of plugins) {
    const migrations = plugin.migrations ?? [];
    const ids = migrations.map(({ id }) => id);
    if (result.has(caps.id)) throw new Error("Duplicate plugin ID");
    if (ids.some((mid) => !mid.trim()) || new Set(ids).size !== ids.length) throw new Error("Invalid migration IDs");
    if (migrations.some(({ checksum }) => !checksum.trim())) throw new Error("Invalid migration checksum");
    result.set(
      caps.id,
      migrations.map(({ id, checksum }) => [id, checksum]),
    );
  }
  return result;
}

export class Activation {
  private current: Generation | undefined;
  private candidate: Generation | undefined;
  private retiring: Generation | undefined;
  private pending: Promise<void> = Promise.resolve();
  private readonly applied = new Map<string, Map<string, Promise<void>>>();
  private closed = false;
  private stopping: Promise<void> | undefined;
  private starting: Promise<void> | undefined;
  constructor(
    private readonly cleanupFailed: () => void,
    private readonly tracing: Tracer,
    private readonly grants?: FrozenGrants,
  ) {}

  start(plugins: readonly Plugin[]): Promise<void> {
    this.starting ??= this.load(plugins);
    return this.starting;
  }

  private async load(plugins: readonly Plugin[]): Promise<void> {
    if (this.closed) throw new Error("Kernel is stopped");
    const admitted = admitPlugins(plugins, this.grants);
    const generation = { lifecycle: new Lifecycle(this.tracing), plugins: admitted, plans: plans(admitted), users: 0 };
    this.current = generation;
    await generation.lifecycle.start(admitted, this.applied);
  }

  ready(): boolean {
    return !this.closed && Boolean(this.current?.lifecycle.ready());
  }

  hasService(name: string): boolean {
    return !this.closed && Boolean(this.current?.lifecycle.has(name));
  }

  async use<T, R>(token: ServiceToken<T>, operation: (service: T) => R | Promise<R>): Promise<R> {
    const generation = this.current;
    if (this.closed || !generation || !generation.lifecycle.ready()) throw new Error("Kernel is not ready");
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

  private async switch(resolve: () => AdmittedPlugin, recovery: boolean): Promise<void> {
    const old = this.current;
    if (!old || this.closed) throw new Error("Kernel is not ready");
    this.checkReady(old, recovery);
    await this.starting;
    if (this.isClosed()) throw new Error("Kernel is not ready");
    const incoming = resolve();
    const plugins = old.plugins.map((item) => (item.caps.id === incoming.caps.id ? incoming : item));
    this.verifyPlugins(old, incoming, plugins);
    const nextPlans = plans(plugins);
    this.validatePlans(old.plans, nextPlans);
    const candidate: Generation = { lifecycle: new Lifecycle(this.tracing), plugins, plans: nextPlans, users: 0 };
    this.candidate = candidate;
    try {
      await candidate.lifecycle.start(plugins, this.applied);
      if (!candidate.lifecycle.ready() || this.isClosed()) throw new Error("Candidate is not ready");
    } catch (error) {
      await candidate.lifecycle.stop();
      throw error;
    } finally {
      this.candidate = undefined;
    }
    this.current = candidate;
    this.retiring = old;
    try {
      await this.drain(old).catch(this.cleanupFailed);
    } finally {
      this.retiring = undefined;
    }
  }

  private verifyPlugins(old: Generation, incoming: AdmittedPlugin, plugins: readonly AdmittedPlugin[]): void {
    if (!old.plans.has(incoming.caps.id)) throw new Error("Unknown plugin");
    for (const item of plugins) {
      if (manifestChecksum(item.plugin.manifest) !== item.caps.checksum) {
        throw new Error(`Manifest checksum mismatch: ${item.caps.id}`);
      }
    }
  }

  private checkReady(old: Generation, recovery: boolean): void {
    if (!recovery && !old.lifecycle.ready()) throw new Error("Kernel is not ready");
  }

  private isClosed(): boolean {
    return this.closed;
  }

  private validatePlans(old: Map<string, MigrationPlan>, next: Map<string, MigrationPlan>): void {
    for (const [id, entries] of next) {
      if (JSON.stringify(entries) !== JSON.stringify(old.get(id))) throw new Error("Incompatible migrations");
    }
  }

  private async drain(generation: Generation): Promise<void> {
    if (generation.users)
      await new Promise<void>((resolve) => {
        generation.drained = resolve;
      });
    await generation.lifecycle.stop();
  }

  stop(): Promise<void> {
    this.closed = true;
    this.current?.lifecycle.halt();
    this.candidate?.lifecycle.halt();
    this.retiring?.lifecycle.halt();
    this.stopping ??= this.finish();
    return this.stopping;
  }

  private async finish(): Promise<void> {
    await Promise.allSettled([this.starting]);
    await this.pending;
    if (this.current) await this.drain(this.current);
  }
}
