import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { health } from "./health.ts";
import { observability } from "./observability.ts";
import { Activation } from "./activation.ts";
import { Supervisor } from "./supervisor.ts";
import { freezeGrants, type HostGrants } from "./lifecycle.ts";
interface KernelHealth {
  live: boolean;
  ready: boolean;
}
interface KernelOptions {
  plugins?: readonly Plugin[];
  grants?: HostGrants;
  watchdog?: { failure: () => Promise<unknown>; plugin: Plugin; wait: (delay: number) => Promise<void>; limit: number };
}
interface Kernel {
  start(): Promise<void>;
  stop(): Promise<void>;
  health(): KernelHealth;
  replace(plugin: Plugin): Promise<void>;
  recover(plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): Promise<void>;
  recovery(): { recovering: boolean; failures: number; error?: unknown };
  use<T, R>(token: ServiceToken<T>, operation: (service: T) => R | Promise<R>): Promise<R>;
  observability: ReturnType<typeof observability>;
}
export function createKernel(options: KernelOptions = {}): Kernel {
  const plugins = [...(options.plugins ?? [])];
  const telemetry = observability();
  const onCleanup = (): void => {
    telemetry.increment("activation.cleanup_failure");
  };
  const activation = new Activation(onCleanup, freezeGrants(options.grants));
  let live = true;
  const supervisor = new Supervisor(
    (plugin) => activation.replace(plugin, true),
    () => live,
  );
  let started = false;
  return {
    observability: telemetry,
    replace: (plugin) => activation.replace(plugin),
    recover: (plugin, wait, limit) => supervisor.recover(plugin, wait, limit),
    recovery: () => supervisor.state(),
    use: (token, operation) => activation.use(token, operation),
    async start() {
      await activation.start(plugins);
      if (!live || started) return;
      started = true;
      if (options.watchdog) {
        const { failure, plugin, wait, limit } = options.watchdog;
        supervisor.watch(failure, plugin, wait, limit);
      }
    },
    async stop() {
      live = false;
      await activation.stop();
    },
    health: () => health(live, started && activation.ready(), plugins.length),
  };
}
