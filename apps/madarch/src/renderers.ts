import { archifyPreviewInput } from "./archify-preview.operation-schemas.ts";
import { operationRegistry } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { archifyRenderer, likec4Renderer, mermaidRenderer, renderer } from "@madarch/contract-renderer";
import { createArchify } from "@madarch/plugin-archify";
import { createLikeC4Preview } from "@madarch/plugin-likec4-preview";
import { createLikeC4 } from "@madarch/plugin-likec4";
import { createMermaid } from "@madarch/plugin-mermaid";
import { createRendererRegistryPlugin } from "@madarch/plugin-renderer-registry";

export function rendererPlugins(): readonly Plugin[] {
  return [
    createMermaid(),
    createLikeC4(),
    createLikeC4Preview(),
    createArchify(),
    createRendererRegistryPlugin(),
    archifyPreview(),
  ];
}

export const rendererGrants = {
  "archify-preview": { read: [operationRegistry, archifyRenderer], provide: [] },
  mermaid: { read: [], provide: [mermaidRenderer] },
  "likec4-preview": { read: [operationRegistry, likec4Renderer], provide: [] },
  likec4: { read: [], provide: [likec4Renderer] },
  archify: { read: [], provide: [archifyRenderer] },
  "renderer-registry": {
    read: [mermaidRenderer, likec4Renderer, archifyRenderer],
    provide: [renderer],
  },
};

function validatePreviewSource(source: string): void {
  const model = JSON.parse(source) as {
    meta?: { repository?: unknown };
    entities?: unknown;
    components?: unknown;
  };
  if (
    model.meta?.repository ||
    [model.entities, model.components].some(
      (nodes) =>
        Array.isArray(nodes) && nodes.some((node: unknown) => node && typeof node === "object" && "sources" in node),
    )
  ) {
    throw new Error("Repository evidence is not supported by diagram previews");
  }
}

function archifyPreview(): Plugin {
  const binding = { owner: "archify-preview", prefix: "archify" };
  return {
    manifest: { id: binding.owner, version: "0.1.0", requires: [operationRegistry, archifyRenderer], provides: [] },
    setup(ctx) {
      const registry = ctx.get(operationRegistry);
      const engine = ctx.get(archifyRenderer);
      if (!registry || !engine) throw new Error("Archify preview services unavailable");
      const off = registry.register(
        {
          ...binding,
          operations: [
            {
              name: "archify.preview",
              description: "Render an Archify diagram preview",
              permission: "diagram.read",
              scope: "workspace",
              mode: "read",
              inputSchema: archifyPreviewInput,
              async handler(input, context) {
                const source = (input as { source: string }).source;
                validatePreviewSource(source);
                const result = await engine.render({ format: "archify", source, timeoutMs: 5000 }, context.signal);
                if (result.status !== "ok" || !result.html) throw new Error("Archify rendering failed");
                return { html: result.html };
              },
            },
          ],
        },
        binding,
      );
      ctx.effect(() => off);
    },
  };
}
