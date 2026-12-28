import { uiPlugin, type UiToken } from "@madarch/contract-ui";
import type { Plugin } from "@madarch/plugin-api";
import { likec4Renderer } from "@madarch/contract-renderer";
import type {
  RenderDiagnostic,
  RenderInput,
  RenderOutput,
  Renderer,
  RendererMetadata,
} from "@madarch/contract-renderer";
import { renderLikeC4Model } from "./engine.ts";
import { buildLikeC4Workspace } from "./workspace.ts";

const METADATA: RendererMetadata = Object.freeze({
  id: "likec4",
  category: "renderer",
  format: "likec4",
  engine: "likec4",
});

function resolveSource(input: RenderInput): { source: string; diagnostics: readonly RenderDiagnostic[] } {
  if (typeof input.source === "string") return { source: input.source, diagnostics: [] };
  if (input.nodes) {
    const built = buildLikeC4Workspace(input.nodes, input.edges ?? [], input.title ?? "Diagram");
    return { source: built.workspace, diagnostics: built.diagnostics };
  }
  return { source: "", diagnostics: [] };
}

function errorOutput(
  surface: "card" | "markdown",
  source: string,
  diagnostics: readonly RenderDiagnostic[],
): RenderOutput {
  return Object.freeze({
    format: "likec4" as const,
    status: "error" as const,
    surface,
    source,
    diagnostics: Object.freeze([...diagnostics]),
  });
}

function preflightError(
  surface: "card" | "markdown",
  source: string,
  baseDiag: readonly RenderDiagnostic[],
  stopped: () => boolean,
  signal?: AbortSignal,
): RenderOutput | undefined {
  const err = (code: string, message: string): RenderOutput =>
    errorOutput(surface, source, [...baseDiag, { severity: "error", code, message }]);
  if (stopped()) return err("RENDERER_STOPPED", "LikeC4 renderer plugin is stopped");
  if (signal?.aborted) return err("ABORTED", "LikeC4 render aborted");
  if (!source.trim()) return err("EMPTY_SOURCE", "LikeC4 source is empty");
  return undefined;
}

async function renderOne(input: RenderInput, stopped: () => boolean, signal?: AbortSignal): Promise<RenderOutput> {
  const surface = input.surface ?? "card";
  const resolved = resolveSource(input);
  const blocked = preflightError(surface, resolved.source, resolved.diagnostics, stopped, signal);
  if (blocked) return blocked;
  try {
    const result = await renderLikeC4Model(resolved.source);
    if (signal?.aborted) {
      return errorOutput(surface, resolved.source, [
        ...resolved.diagnostics,
        { severity: "error", code: "ABORTED", message: "LikeC4 render aborted" },
      ]);
    }
    const diagnostics = Object.freeze([...resolved.diagnostics, ...result.diagnostics]);
    if (!result.ok) return errorOutput(surface, resolved.source, diagnostics);
    return Object.freeze({
      format: "likec4" as const,
      status: "ok" as const,
      surface,
      source: resolved.source,
      mimeType: "application/json" as const,
      model: result.model,
      diagnostics,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return errorOutput(surface, resolved.source, [
      ...resolved.diagnostics,
      { severity: "error", code: "LIKEC4_RENDER_ERROR", message },
    ]);
  }
}

export function createLikeC4(): Plugin {
  return {
    manifest: {
      version: "0.1.0",
      id: "likec4",
      requires: [],
      provides: [likec4Renderer],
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
      ctx.provide(likec4Renderer, service);
    },
  };
}

export const likec4Ui: UiToken = { name: "ui.renderer.likec4", version: "1.0.0" };
export function createLikeC4Ui() {
  return uiPlugin(likec4Ui, {
    slot: "renderer",
    version: "1.0.0",
    entry: new URL("./browser.tsx", import.meta.url).pathname,
    formats: ["likec4"],
  });
}
