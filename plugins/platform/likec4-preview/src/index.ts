import { operationRegistry } from "@madarch/contract-operations";
import { likec4Renderer } from "@madarch/contract-renderer";
import type { Plugin } from "@madarch/plugin-api";
import { registerPreview } from "./preview.ts";

export function createLikeC4Preview(): Plugin {
  return {
    manifest: { id: "likec4-preview", version: "0.1.0", requires: [operationRegistry, likec4Renderer], provides: [] },
    setup(ctx) {
      const registry = ctx.get(operationRegistry);
      const engine = ctx.get(likec4Renderer);
      if (!registry || !engine) throw new Error("LikeC4 preview services unavailable");
      ctx.effect(() => registerPreview(registry, engine));
    },
  };
}
