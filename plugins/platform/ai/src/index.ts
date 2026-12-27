import { resolvePolicyAndDriver } from "@madarch/ai-run-support";
import { AiError, aiFor, aiProvider, aiStore, type Ai, type AiProvider } from "@madarch/contract-ai";
import type { Plugin } from "@madarch/plugin-api";
import type { AiHost } from "./access.ts";
import { aiSettingsOperations } from "./settings-operations.ts";
import { operationRegistry } from "@madarch/contract-operations";
import { openManagedSession, type ObsCfg } from "./open.ts";
type Opts = { host: AiHost; consumers: readonly string[]; driverIds?: readonly string[]; observer?: ObsCfg; profiles?: readonly import("./settings-operations.ts").Profile[] };
export function createAiPlatform(opts: Opts): Plugin {
  const cToks = opts.consumers.map((id) => ({ id, token: aiFor(id) }));
  const dToks = (opts.driverIds ?? []).map((id) => ({ id, token: aiProvider(id) }));
  return {
    manifest: {
      version: "1.0.0",
      id: "platform.ai",
      requires: [operationRegistry],
      optional: [aiStore, ...dToks.map((d) => d.token)],
      provides: cToks.map((c) => c.token),
    },
    setup(ctx) {
      const registry = ctx.get(operationRegistry);
      if (registry && opts.profiles && ctx.get(aiStore))
        ctx.effect(() => registry.register(aiSettingsOperations(opts.host, ctx.get(aiStore), new Map(), opts.profiles ?? []), { owner: "platform.ai", prefix: "ai.settings" }));
      const providers = new Map<string, AiProvider>();
      for (const { id, token } of dToks) {
        const p = ctx.get(token);
        if (p) providers.set(id, p);
      }
      const ac = new AbortController();
      ctx.effect(() => () => {
        ac.abort(new Error("AI platform stopped"));
      });
      const rt = { host: opts.host, store: ctx.get(aiStore), providers, lifecycle: ac.signal, observer: opts.observer };
      for (const { id, token } of cToks)
        ctx.provide(
          token,
          Object.freeze<Ai>({
            open: (i, s) => openManagedSession(rt, id, i, s),
            isAvailable: async (workspaceId, signal) => {
              try {
                await resolvePolicyAndDriver(rt, workspaceId, signal);
                return true;
              } catch (e) {
                if (e instanceof AiError && (e.code === "ai_disabled" || e.code === "provider_unavailable"))
                  return false;
                throw e;
              }
            },
          }),
        );
    },
  };
}
