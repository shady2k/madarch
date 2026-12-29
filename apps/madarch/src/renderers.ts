import { archifyPreviewInput } from "./archify-preview.operation-schemas.ts";
import { OperationDiagnosticError, operationRegistry } from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import { archifyRenderer, likec4Renderer, mermaidRenderer, renderer } from "@madarch/contract-renderer";
import { createArchify } from "@madarch/plugin-archify";
import { createLikeC4 } from "@madarch/plugin-likec4";
import { createMermaid } from "@madarch/plugin-mermaid";
import { createRendererRegistryPlugin } from "@madarch/plugin-renderer-registry";

export function rendererPlugins(): readonly Plugin[] {
  return [
    createMermaid(),
    createLikeC4(),
    createArchify(),
    createRendererRegistryPlugin(),
    archifyPreview(),
    likec4Preview(),
  ];
}

export const rendererGrants = {
  "likec4-preview": { read: [operationRegistry, likec4Renderer], provide: [] },
  "archify-preview": { read: [operationRegistry, archifyRenderer], provide: [] },
  mermaid: { read: [], provide: [mermaidRenderer] },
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
    throw new OperationDiagnosticError(
      "preview_source_rejected",
      "Repository evidence is not supported by diagram previews",
    );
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
                if (result.status !== "ok" || !result.html) {
                  const firstDiag = result.diagnostics[0];
                  throw new OperationDiagnosticError("render_failed", firstDiag?.message ?? "Archify rendering failed");
                }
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

function likec4Preview(): Plugin {
  const binding = { owner: "likec4-preview", prefix: "likec4" };
  return {
    manifest: { id: binding.owner, version: "0.1.0", requires: [operationRegistry, likec4Renderer], provides: [] },
    setup(ctx) {
      const registry = ctx.get(operationRegistry);
      const engine = ctx.get(likec4Renderer);
      if (!registry || !engine) throw new Error("LikeC4 preview services unavailable");
      const off = registry.register(
        {
          ...binding,
          operations: [
            {
              name: "likec4.preview",
              description: "Render an LikeC4 diagram preview",
              permission: "diagram.read",
              scope: "workspace",
              mode: "read",
              inputSchema: archifyPreviewInput,
              async handler(input, context) {
                const source = (input as { source: string }).source;
                const result = await engine.render({ format: "likec4", source, timeoutMs: 5000 }, context.signal);
                return { status: result.status, model: result.model, diagnostics: result.diagnostics };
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
