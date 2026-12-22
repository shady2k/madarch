import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import type { Plugin } from "@madarch/plugin-api";
import { mermaidRenderer, type RenderInput, type Renderer } from "@madarch/contract-renderer";
import { startWorker } from "./worker-client.ts";
import { erdMermaid } from "./erd.ts";
import { flowchartMermaid } from "./flowchart.ts";
import { sequenceMermaid } from "./sequence.ts";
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
function checkSignals(lifetime: AbortSignal, signal?: AbortSignal) {
  return lifetime.aborted ? STOPPED : signal?.aborted ? ABORTED : undefined;
}
function renderWith(render: Awaited<ReturnType<typeof startWorker>>, lifetime: AbortSignal): Renderer["render"] {
  return async (input, signal) => {
    const cancelled = () => checkSignals(lifetime, signal);
    const surface = input.surface ?? "card";
    let source = "";
    let svg: string | undefined;
    let diagnostic = EMPTY_SOURCE;
    try {
      source = resolveSource(input);
      if (!cancelled() && source.trim()) svg = await render(input, source, signal);
    } catch (error) {
      diagnostic = { code: "MERMAID_RENDER_ERROR", message: String(error) };
    }
    const blocked = cancelled();
    const result = { format: "mermaid" as const, source, surface };
    if (svg !== undefined && !blocked)
      return Object.freeze({
        ...result,
        status: "ok",
        mimeType: "image/svg+xml",
        svg,
        diagnostics: Object.freeze([]),
      });
    return Object.freeze({
      ...result,
      status: "error",
      diagnostics: Object.freeze([Object.freeze({ severity: "error" as const, ...(blocked ?? diagnostic) })]),
    });
  };
}
export function createMermaid(): Plugin {
  return {
    manifest: {
      id: "mermaid",
      requires: [],
      provides: [mermaidRenderer.name],
      description: "Mermaid diagram renderer (category: renderer)",
    },
    async setup(ctx) {
      const render = renderWith(await startWorker(ctx), ctx.signal);
      ctx.provide(mermaidRenderer, Object.freeze({ metadata: METADATA, render }));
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
