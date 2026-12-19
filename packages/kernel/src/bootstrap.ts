import type { Plugin } from "@madarch/plugin-api";
import { health } from "./health.ts";
import { observability } from "./observability.ts";
import { Lifecycle } from "./lifecycle.ts";

interface KernelHealth {
  live: boolean;
  ready: boolean;
}
interface KernelOptions {
  plugins?: readonly Plugin[];
}
interface Kernel {
  start(): Promise<void>;
  stop(): Promise<void>;
  health(): KernelHealth;
  observability: ReturnType<typeof observability>;
}
export function createKernel(options: KernelOptions = {}): Kernel {
  const plugins = options.plugins ?? [];
  const lifecycle = new Lifecycle();
  let live = true;
  let started = false;
  return {
    observability: observability(),
    async start() {
      await lifecycle.start(plugins);
      started = true;
    },
    async stop() {
      live = false;
      await lifecycle.stop();
    },
    health: () => health(live, started && lifecycle.ready(), plugins.length),
  };
}
