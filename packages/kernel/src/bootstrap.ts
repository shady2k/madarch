import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import { health } from "./health.ts";
import { observability } from "./observability.ts";
import { createTracing } from "./tracing.ts";
import { Activation } from "./activation.ts";
import { Supervisor } from "./supervisor.ts";
import { freezeGrants, type Capability, type HostGrants } from "./lifecycle.ts";
interface KernelOptions {
  plugins?: readonly Plugin[];
  grants?: HostGrants;
  requiredServices?: readonly Capability[];
  watchdog?: { failure: () => Promise<unknown>; plugin: Plugin; wait: (delay: number) => Promise<void>; limit: number };
}
interface Kernel {
  start(): Promise<void>;
  stop(): Promise<void>;
  health(): ReturnType<typeof health>;
  plugins(): ReturnType<Activation["plugins"]>;
  replace(plugin: Plugin): Promise<void>;
  recover(plugin: Plugin, wait: (delay: number) => Promise<void>, limit: number): Promise<void>;
  recovery(): { recovering: boolean; failures: number; error?: unknown };
  use<T, R>(token: ServiceToken<T>, operation: (service: T) => R | Promise<R>): Promise<R>;
  observability: Omit<ReturnType<typeof observability>, "subscribeWhen">;
}
export function createKernel(options: KernelOptions = {}): Kernel {
  const plugins = [...(options.plugins ?? [])];
  const required = (options.requiredServices ?? []).map((ref) => (typeof ref === "string" ? ref : { ...ref }));
  const { subscribeWhen, ...telemetry } = observability();
  const tracing = createTracing(telemetry);
  const activation = new Activation(
    telemetry.increment.bind(null, "activation.cleanup_failure"),
    tracing,
    subscribeWhen,
    freezeGrants(options.grants),
  );
  let live = true;
  const supervisor = new Supervisor(
    (plugin) => activation.admit(plugin),
    (admitted) => activation.recoverReplace(admitted),
    () => live,
  );
  let started = false;
  return {
    observability: telemetry,
    plugins: () => activation.plugins(),
    replace: (plugin) => activation.replace(plugin),
    recover: (plugin, wait, limit) => supervisor.recover(plugin, wait, limit),
    recovery: () => supervisor.state(),
    use: (token, operation) => activation.use(token, operation),
    async start() {
      await activation.start(plugins);
      if (!live || started) return;
      started = true;
      const w = options.watchdog;
      if (w) supervisor.watch(w.failure, w.plugin, w.wait, w.limit);
    },
    async stop() {
      live = false;
      await activation.stop();
    },
    health: () => health(live, started, activation.ready(), required, (name) => activation.hasService(name)),
  };
}
