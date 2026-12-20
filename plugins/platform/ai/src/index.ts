import { aiFor, aiProvider, aiStore, type Ai, type AiProvider } from "@madarch/contract-ai";
import type { Plugin } from "@madarch/plugin-api";
import type { AiHost } from "./access.ts";
import { openManagedSession } from "./session.ts";

export type { AiHost, AiHostAccess } from "./access.ts";

export interface AiPlatformOptions {
  readonly host: AiHost;
  readonly consumers: readonly string[];
  readonly driverIds?: readonly string[];
}

export function createAiPlatform(options: AiPlatformOptions): Plugin {
  const driverIds = options.driverIds ?? [];
  const consumerTokens = options.consumers.map((id) => ({ id, token: aiFor(id) }));
  const driverTokens = driverIds.map((id) => ({ id, token: aiProvider(id) }));
  return {
    manifest: {
      id: "platform.ai",
      requires: [],
      optional: [aiStore.name, ...driverTokens.map((d) => d.token.name)],
      provides: consumerTokens.map((c) => c.token.name),
    },
    setup(ctx) {
      const store = ctx.get(aiStore);
      const providers = new Map<string, AiProvider>();
      for (const { id, token } of driverTokens) {
        const provider = ctx.get(token);
        if (provider) providers.set(id, provider);
      }
      const ac = new AbortController();
      ctx.effect(() => () => {
        ac.abort(new Error("AI platform stopped"));
      });
      const rt = { host: options.host, store, providers, lifecycle: ac.signal };
      for (const { id, token } of consumerTokens) {
        const boundAi: Ai = Object.freeze({
          open: (input, signal) => openManagedSession(rt, id, input, signal),
        });
        ctx.provide(token, boundAi);
      }
    },
  };
}
