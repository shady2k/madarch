import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OwnerBackend } from "./owner-record.ts";
import type { TranslationService } from "./types.ts";

export const translation: ServiceToken<TranslationService> = { name: "translation", version: "1.0.0" };
type Registry = {
  register(
    provider: { readonly owner: string; readonly prefix: string; readonly operations: readonly unknown[] },
    binding: { readonly owner: string; readonly prefix: string },
  ): () => void;
};
const graphToken: ServiceToken<OwnerBackend> = { name: "graph", version: "1.0.0" };
const registryToken: ServiceToken<Registry> = { name: "operations.registry", version: "1.0.0" };

export function createOwnerTranslations(ownerPrefixes: readonly string[]): Plugin {
  return {
    manifest: {
      id: "translation-owner-operations",
      requires: [graphToken.name, registryToken.name],
      optional: [translation.name],
      provides: [],
    },
    setup(ctx) {
      const [backend, registry, host] = [ctx.get(graphToken), ctx.get(registryToken), ctx.get(translation)];
      if (!backend || !registry) throw new Error("Missing graph or operation registry");
      for (const group of host?.ownerOperations(backend, ownerPrefixes) ?? []) {
        const binding = { owner: group.owner, prefix: group.owner };
        ctx.effect(() => registry.register({ ...binding, operations: [...group.operations] }, binding));
      }
    },
  };
}
