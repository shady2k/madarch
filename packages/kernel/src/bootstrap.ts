import type { ExtensionResolver, Plugin, ServiceCall, ServiceToken } from "@madarch/plugin-api";
import { health } from "./health.ts";
import { observability } from "./observability.ts";
import { createTracing } from "./tracing.ts";
import { Activation, type AdmissionValidator } from "./activation.ts";
import { Supervisor } from "./supervisor.ts";
import { freezeGrants, type Capability, type HostGrants } from "./lifecycle.ts";
// A host-provided Plugin object is built-in code; an external artifact is never imported here.
import type { KernelValue } from "./observability.ts";
type PluginSource = Plugin | Readonly<{ trust: "untrusted"; id: string; load: () => unknown }>;
function trusted(source: PluginSource): Plugin {
  if ("trust" in source) {
    throw Object.assign(new Error(`Process isolation unavailable: ${source.id}`), { code: "SANDBOX_UNAVAILABLE" });
  }
  return source;
}
interface KernelOptions {
  plugins?: readonly PluginSource[];
  admissionValidators?: readonly AdmissionValidator[];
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
  validateSelection(ids: Iterable<string>): void;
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
  const activation = new Activation(
    telemetry.increment.bind(null, "activation.cleanup_failure"),
    createTracing(telemetry, options.interceptServiceCall),
    subscribeWhen,
    freezeGrants(options.grants, options.inspectExtensions),
    [...(options.admissionValidators ?? [])],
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
    validateSelection: activation.validateSelection.bind(activation),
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
