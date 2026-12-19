import type { Plugin } from "@madarch/plugin-api";
import {
  archifyRenderer,
  createRendererRegistry,
  likec4Renderer,
  mermaidRenderer,
  renderer,
  type RendererRegistry,
} from "@madarch/contract-renderer";
import { createArchify } from "@madarch/plugin-archify";
import { createLikeC4 } from "@madarch/plugin-likec4";
import { createMermaid } from "@madarch/plugin-mermaid";

function createRendererHost(): Plugin {
  return {
    manifest: {
      id: "renderer-registry",
      requires: [],
      optional: [mermaidRenderer.name, likec4Renderer.name, archifyRenderer.name],
      provides: [renderer.name],
    },
    setup(ctx) {
      const registry: RendererRegistry = createRendererRegistry([
        ctx.get(mermaidRenderer),
        ctx.get(likec4Renderer),
        ctx.get(archifyRenderer),
      ]);
      ctx.provide(renderer, registry);
    },
  };
}

export function rendererPlugins(): readonly Plugin[] {
  return [createMermaid(), createLikeC4(), createArchify(), createRendererHost()];
}

export const rendererGrants = {
  mermaid: { read: [], provide: [mermaidRenderer.name] },
  likec4: { read: [], provide: [likec4Renderer.name] },
  archify: { read: ["operations.v1", "graph.v1"], provide: [archifyRenderer.name] },
  "renderer-registry": {
    read: [mermaidRenderer.name, likec4Renderer.name, archifyRenderer.name],
    provide: [renderer.name],
  },
};
