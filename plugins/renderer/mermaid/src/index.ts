import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import type { Plugin } from "@madarch/plugin-api";
import { mermaidRenderer } from "@madarch/contract-renderer";
import type { RenderInput, RenderOutput, Renderer, RendererMetadata } from "@madarch/contract-renderer";
import { renderMermaidSvg } from "./engine.ts";
import { erdMermaid } from "./erd.ts";
import { flowchartMermaid } from "./flowchart.ts";

const METADATA: RendererMetadata = Object.freeze({
  id: "mermaid",
  category: "renderer",
  format: "mermaid",
  engine: "mermaid",
});

function resolveSource(input: RenderInput): string {
  if (typeof input.source === "string") return input.source;
  if (input.erd) return erdMermaid(input.erd);
  if (input.nodes) return flowchartMermaid(input.nodes, input.edges ?? []);
  return "";
}

function errorOutput(surface: "card" | "markdown", source: string, code: string, message: string): RenderOutput {
  return Object.freeze({
    format: "mermaid" as const,
    status: "error" as const,
    surface,
    source,
    diagnostics: Object.freeze([Object.freeze({ severity: "error" as const, code, message })]),
  });
}

function preflightError(
  surface: "card" | "markdown",
  source: string,
  stopped: () => boolean,
  signal?: AbortSignal,
): RenderOutput | undefined {
  if (stopped()) return errorOutput(surface, source, "RENDERER_STOPPED", "Mermaid renderer plugin is stopped");
  if (signal?.aborted) return errorOutput(surface, source, "ABORTED", "Mermaid render aborted");
  if (!source.trim()) return errorOutput(surface, source, "EMPTY_SOURCE", "Mermaid source is empty");
  return undefined;
}

async function renderOne(input: RenderInput, stopped: () => boolean, signal?: AbortSignal): Promise<RenderOutput> {
  const surface = input.surface ?? "card";
  const source = resolveSource(input);
  const blocked = preflightError(surface, source, stopped, signal);
  if (blocked) return blocked;
  try {
    const svg = await renderMermaidSvg(source, input.theme ?? "light");
    if (signal?.aborted) return errorOutput(surface, source, "ABORTED", "Mermaid render aborted");
    return Object.freeze({
      format: "mermaid" as const,
      status: "ok" as const,
      surface,
      source,
      mimeType: "image/svg+xml" as const,
      svg,
      diagnostics: Object.freeze([]),
    });
  } catch (err) {
    return errorOutput(surface, source, "MERMAID_RENDER_ERROR", err instanceof Error ? err.message : String(err));
  }
}

export function createMermaid(): Plugin {
  return {
    manifest: {
      id: "mermaid",
      requires: [],
      provides: [mermaidRenderer.name],
      description: "Mermaid diagram renderer (category: renderer)",
    },
    setup(ctx) {
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
      });
      const service: Renderer = Object.freeze({
        metadata: METADATA,
        render: (input: RenderInput, signal?: AbortSignal) =>
          renderOne(input, () => stopped || ctx.signal.aborted, signal),
      });
      ctx.provide(mermaidRenderer, service);
    },
  };
}

export const mermaidUi: UiToken = { name: "ui.renderer.mermaid", version: "1.0.0" };
export function createMermaidUi() {
  return uiPlugin(mermaidUi, {
    slot: "renderer",
    version: "1.0.0",
    entry: new URL("./browser.ts", import.meta.url).pathname,
    formats: ["mermaid"],
  });
}
