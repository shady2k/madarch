import type { Plugin } from "@madarch/plugin-api";
import { archifyRenderer, likec4Renderer, mermaidRenderer, renderer } from "@madarch/contract-renderer";
import { createArchify } from "@madarch/plugin-archify";
import { createLikeC4 } from "@madarch/plugin-likec4";
import { createMermaid } from "@madarch/plugin-mermaid";
import { createRendererRegistryPlugin } from "@madarch/plugin-renderer-registry";

export function rendererPlugins(): readonly Plugin[] {
  return [createMermaid(), createLikeC4(), createArchify(), createRendererRegistryPlugin()];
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
