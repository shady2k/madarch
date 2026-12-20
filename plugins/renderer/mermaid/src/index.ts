import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import type { Plugin } from "@madarch/plugin-api";
import { mermaidRenderer } from "@madarch/contract-renderer";
import type { RenderInput, RenderOutput, Renderer, RenderSurface } from "@madarch/contract-renderer";
import { renderMermaidSvg } from "./engine.ts";
import { erdMermaid } from "./erd.ts";
import { flowchartMermaid } from "./flowchart.ts";
import { sequenceMermaid } from "./sequence.ts";
import { bindDiagram } from "./bindings.ts";
const METADATA = Object.freeze({ id: "mermaid", category: "renderer", format: "mermaid", engine: "mermaid" });
function resolveSource(input: RenderInput): string {
  if (typeof input.source === "string") return input.source;
  if (input.erd) return erdMermaid(input.erd);
  if (input.sequence) return sequenceMermaid(input.sequence);
  if (input.nodes) return flowchartMermaid(input.nodes, input.edges ?? []);
  return "";
}
const STOPPED = { code: "RENDERER_STOPPED", message: "Mermaid renderer plugin is stopped" };
const ABORTED = { code: "ABORTED", message: "Mermaid render aborted" };
const EMPTY_SOURCE = { code: "EMPTY_SOURCE", message: "Mermaid source is empty" };
function preflight(source: string, stopped: () => boolean, signal?: AbortSignal) {
  if (stopped()) return STOPPED;
  if (signal?.aborted) return ABORTED;
  return source.trim() ? undefined : EMPTY_SOURCE;
}
function failure(surface: RenderSurface, source: string, diagnostic: { code: string; message: string }): RenderOutput {
  return Object.freeze({
    format: "mermaid",
    status: "error",
    surface,
    source,
    diagnostics: Object.freeze([Object.freeze({ severity: "error" as const, ...diagnostic })]),
  });
}
async function renderOne(input: RenderInput, stopped: () => boolean, signal?: AbortSignal): Promise<RenderOutput> {
  const surface = input.surface ?? "card";
  let source = "";
  try {
    source = resolveSource(input);
    const blocked = preflight(source, stopped, signal);
    if (blocked) return failure(surface, source, blocked);
    const svg = await renderMermaidSvg(source, input.theme ?? "light");
    if (signal?.aborted) return failure(surface, source, ABORTED);
    return Object.freeze({
      format: "mermaid" as const,
      status: "ok" as const,
      surface,
      source,
      mimeType: "image/svg+xml" as const,
      svg: bindDiagram(svg, input),
      diagnostics: Object.freeze([]),
    });
  } catch (err) {
    return failure(surface, source, {
      code: "MERMAID_RENDER_ERROR",
      message: err instanceof Error ? err.message : String(err),
    });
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
    formats: ["mermaid", "mermaid-sequence"],
  });
}
