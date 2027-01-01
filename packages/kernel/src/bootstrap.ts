import type { ExtensionResolver, Plugin, ServiceCall, ServiceToken } from "@madarch/plugin-api";
import { health } from "./health.ts";
import { observability } from "./observability.ts";
import { createTracing } from "./tracing.ts";
import { Activation } from "./activation.ts";
import { Supervisor } from "./supervisor.ts";
import { freezeGrants, type Capability, type HostGrants } from "./lifecycle.ts";
// A host-provided Plugin object is built-in code; an external artifact is never imported here.
type KernelValue = object | string | number | boolean | bigint | symbol | null | undefined;
type PluginSource = Plugin | Readonly<{ trust: "untrusted"; id: string; load: () => KernelValue }>;
function trusted(source: PluginSource): Plugin {
  if ("trust" in source) {
    throw Object.assign(new Error(`Process isolation unavailable: ${source.id}`), { code: "SANDBOX_UNAVAILABLE" });
  }
  return source;
}
interface KernelOptions {
  plugins?: readonly PluginSource[];
  interceptServiceCall?: (call: ServiceCall) => void;
  inspectExtensions?: ExtensionResolver;
  grants?: HostGrants;
  requiredServices?: readonly Capability[];
  watchdog?: {
    failure: () => Promise<unknown>;
    plugin: PluginSource;
    wait: (delay: number) => Promise<void>;
    limit: number;
  };
}
interface Kernel {
  start(): Promise<void>;
  stop(): Promise<void>;
  health(): ReturnType<typeof health>;
  plugins: Activation["plugins"];
  manifests: Activation["manifests"];
  events: Activation["events"];
  replace(plugin: PluginSource): Promise<void>;
  recover(plugin: PluginSource, wait: (delay: number) => Promise<void>, limit: number): Promise<void>;
  recovery(): { recovering: boolean; failures: number; error?: KernelValue };
  use<T, R>(token: ServiceToken<T>, operation: (service: T) => R | Promise<R>): Promise<R>;
  observability: Omit<ReturnType<typeof observability>, "subscribeWhen">;
}
export function createKernel(options: KernelOptions = {}): Kernel {
  const sources = [...(options.plugins ?? [])],
    required = (options.requiredServices ?? []).map((ref) => ({ ...ref }));
  const { subscribeWhen, ...telemetry } = observability();
  const tracing = createTracing(telemetry, options.interceptServiceCall);
  const activation = new Activation(
    telemetry.increment.bind(null, "activation.cleanup_failure"),
    tracing,
    subscribeWhen,
    freezeGrants(options.grants, options.inspectExtensions),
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
    plugins: (view) => activation.plugins(view),
    manifests: activation.manifests,
    events: activation.events,
    replace: async (plugin) => activation.replace(trusted(plugin)),
    recover: async (plugin, wait, limit) => supervisor.recover(trusted(plugin), wait, limit),
    recovery: () => supervisor.state(),
    use: (token, operation) => activation.use(token, operation),
    async start() {
      const w = options.watchdog;
      const backup = w && trusted(w.plugin);
      await activation.start(sources.map(trusted));
      if (!live || started) return;
      started = true;
      if (w && backup) supervisor.watch(w.failure, backup, w.wait, w.limit);
    },
    stop: () => ((live = false), activation.stop()),
    health: () => health(live, started, activation.ready(), required, (name) => activation.hasService(name)),
  };
}
