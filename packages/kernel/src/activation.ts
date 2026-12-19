import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { Lifecycle } from "./lifecycle.ts";

interface Generation {
  lifecycle: Lifecycle;
  plugins: readonly Plugin[];
  plans: Map<string, string[]>;
  users: number;
  drained?: () => void;
}

function plans(plugins: readonly Plugin[]): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const plugin of plugins) {
    const ids = (plugin.migrations ?? []).map(({ id }) => id);
    if (result.has(plugin.manifest.id)) throw new Error("Duplicate plugin ID");
    if (ids.some((id) => !id.trim()) || new Set(ids).size !== ids.length) throw new Error("Invalid migration IDs");
    result.set(plugin.manifest.id, ids);
  }
  return result;
}

export class Activation {
  private current: Generation | undefined;
  private candidate: Generation | undefined;
  private pending: Promise<void> = Promise.resolve();
  private readonly applied = new Map<string, Map<string, Promise<void>>>();
  private closed = false;
  private stopping: Promise<void> | undefined;
  private starting: Promise<void> | undefined;
  constructor(private readonly cleanupFailed: () => void) {}

  start(plugins: readonly Plugin[]): Promise<void> {
    this.starting ??= this.load(plugins);
    return this.starting;
  }

  private async load(plugins: readonly Plugin[]): Promise<void> {
    if (this.closed) throw new Error("Kernel is stopped");
    const generation = { lifecycle: new Lifecycle(), plugins, plans: plans(plugins), users: 0 };
    this.current = generation;
    await generation.lifecycle.start(plugins, this.applied);
  }

  ready(): boolean {
    return !this.closed && Boolean(this.current?.lifecycle.ready());
  }

  async use<T, R>(token: ServiceToken<T>, operation: (service: T) => R | Promise<R>): Promise<R> {
    const generation = this.current;
    if (this.closed || !generation || !generation.lifecycle.ready()) throw new Error("Kernel is not ready");
    generation.users++;
    try {
      return await operation(generation.lifecycle.get(token));
    } finally {
      generation.users--;
      if (!generation.users) generation.drained?.();
    }
  }

  replace(plugin: Plugin, recovery = false): Promise<void> {
    const operation = this.pending.then(() => this.switch(plugin, recovery));
    this.pending = operation.catch(() => {});
    return operation;
  }

  private async switch(plugin: Plugin, recovery: boolean): Promise<void> {
    const old = this.current;
    if (!old || this.closed) throw new Error("Kernel is not ready");
    this.checkReady(old, recovery);
    await this.starting;
    if (this.isClosed()) throw new Error("Kernel is not ready");
    if (!old.plans.has(plugin.manifest.id)) throw new Error("Unknown plugin");
    const plugins = old.plugins.map((item) => (item.manifest.id === plugin.manifest.id ? plugin : item));
    const nextPlans = plans(plugins);
    this.validatePlans(old.plans, nextPlans);
    const candidate: Generation = { lifecycle: new Lifecycle(), plugins, plans: nextPlans, users: 0 };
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
    await this.drain(old).catch(this.cleanupFailed);
  }

  private checkReady(old: Generation, recovery: boolean): void {
    if (!recovery && !old.lifecycle.ready()) throw new Error("Kernel is not ready");
  }

  private isClosed(): boolean {
    return this.closed;
  }

  private validatePlans(old: Map<string, string[]>, next: Map<string, string[]>): void {
    for (const [id, ids] of next) {
      if (JSON.stringify(ids) !== JSON.stringify(old.get(id))) throw new Error("Incompatible migrations");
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
    this.stopping ??= this.finish();
    return this.stopping;
  }

  private async finish(): Promise<void> {
    await Promise.allSettled([this.starting]);
    await this.pending;
    if (this.current) await this.drain(this.current);
  }
}
