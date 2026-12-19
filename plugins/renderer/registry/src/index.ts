import type { Plugin } from "@madarch/plugin-api";
import {
  archifyRenderer,
  likec4Renderer,
  mermaidRenderer,
  renderer,
  type DiagramFormat,
  type RenderInput,
  type RenderOutput,
  type RenderSurface,
  type Renderer,
  type RendererMetadata,
  type RendererRegistry,
} from "@madarch/contract-renderer";

function fallbackSource(input: RenderInput): string {
  if (typeof input.source === "string") return input.source;
  if (input.erd) return JSON.stringify(input.erd);
  if (input.graph) return JSON.stringify(input.graph);
  if (input.nodes) return JSON.stringify({ nodes: input.nodes, edges: input.edges ?? [] });
  return "";
}

function unavailableOutput(input: RenderInput, surface: RenderSurface): RenderOutput {
  return Object.freeze({
    format: input.format,
    status: "unavailable" as const,
    surface,
    source: fallbackSource(input),
    diagnostics: Object.freeze([
      Object.freeze({
        severity: "warning" as const,
        code: "RENDERER_UNAVAILABLE",
        message: `Renderer "${input.format}" is not enabled; raw source preserved`,
      }),
    ]),
  });
}

function createRendererRegistry(renderers: readonly (Renderer | undefined)[]): RendererRegistry {
  const byFormat = new Map<DiagramFormat, Renderer>();
  for (const item of renderers) {
    if (item) byFormat.set(item.metadata.format, item);
  }
  const list = (): readonly RendererMetadata[] =>
    Object.freeze([...byFormat.values()].map((item) => Object.freeze({ ...item.metadata })));
  const has = (format: DiagramFormat): boolean => byFormat.has(format);
  const render = async (input: RenderInput, signal?: AbortSignal): Promise<RenderOutput> => {
    const surface: RenderSurface = input.surface ?? "card";
    const active = byFormat.get(input.format);
    if (!active) return unavailableOutput(input, surface);
    return active.render({ ...input, surface }, signal);
  };
  return Object.freeze({ list, has, render });
}

export function createRendererRegistryPlugin(): Plugin {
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
