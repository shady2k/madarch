import type { Plugin } from "@madarch/plugin-api";
import { operations } from "@madarch/contract-operations";
import type { Operations } from "@madarch/contract-operations";
import { archifyRenderer } from "@madarch/contract-renderer";
import type { RenderInput, RenderOutput, Renderer, RendererMetadata } from "@madarch/contract-renderer";
import { buildArchitectureDocument, buildErdDocument } from "./document.ts";
import { renderArchifyDocument } from "./engine.ts";
import { graphReaderToken, readGraphSnapshot, type GraphReader } from "./graph-source.ts";

const METADATA: RendererMetadata = Object.freeze({
  id: "archify",
  category: "renderer",
  format: "archify",
  engine: "archify",
});

interface ArchifySources {
  readonly getGraph: () => GraphReader | undefined;
  readonly getOps: () => Operations | undefined;
}

function errorOutput(surface: "card" | "markdown", source: string, code: string, message: string): RenderOutput {
  return Object.freeze({
    format: "archify" as const,
    status: "error" as const,
    surface,
    source,
    diagnostics: Object.freeze([Object.freeze({ severity: "error" as const, code, message })]),
  });
}

function parseJsonDocument(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Archify JSON source must be an object");
  }
  return parsed as Record<string, unknown>;
}

async function resolveGraphDoc(
  input: RenderInput,
  sources: ArchifySources,
  signal: AbortSignal,
): Promise<{ readonly document: Record<string, unknown>; readonly source: string }> {
  if (!input.graph) throw new Error("Missing graph query");
  const snap = await readGraphSnapshot(
    input.graph,
    { graph: sources.getGraph(), operations: sources.getOps() },
    signal,
  );
  const title = input.graph.title ?? input.title ?? "Graph";
  const lang = input.graph.language ?? input.language;
  const doc = buildArchitectureDocument(snap.nodes, snap.edges, title, lang);
  return { document: doc, source: JSON.stringify(doc) };
}

async function resolveDocument(
  input: RenderInput,
  sources: ArchifySources,
  signal: AbortSignal,
): Promise<{ readonly document: Record<string, unknown>; readonly source: string }> {
  if (typeof input.source === "string") return { document: parseJsonDocument(input.source), source: input.source };
  if (input.erd) {
    const doc = buildErdDocument(input.erd, input.language);
    return { document: doc, source: JSON.stringify(doc) };
  }
  if (input.graph) return resolveGraphDoc(input, sources, signal);
  if (input.nodes) {
    const doc = buildArchitectureDocument(
      input.nodes,
      input.edges ?? [],
      input.title ?? "Architecture",
      input.language,
    );
    return { document: doc, source: JSON.stringify(doc) };
  }
  throw new Error("Archify input requires source, erd, graph, or nodes");
}

function initialSource(input: RenderInput): string {
  if (typeof input.source === "string") return input.source;
  if (input.erd) return JSON.stringify(input.erd);
  if (input.graph) return JSON.stringify(input.graph);
  if (input.nodes) return JSON.stringify({ nodes: input.nodes, edges: input.edges ?? [] });
  return "";
}

function preflightError(
  surface: "card" | "markdown",
  rawSource: string,
  stopped: () => boolean,
  signal?: AbortSignal,
): RenderOutput | undefined {
  if (stopped()) return errorOutput(surface, rawSource, "RENDERER_STOPPED", "Archify renderer plugin is stopped");
  if (signal?.aborted) return errorOutput(surface, rawSource, "ABORTED", "Archify render aborted");
  return undefined;
}

async function renderOne(
  input: RenderInput,
  sources: ArchifySources,
  stopped: () => boolean,
  pluginSignal: AbortSignal,
  signal?: AbortSignal,
): Promise<RenderOutput> {
  const surface = input.surface ?? "card";
  const rawSource = initialSource(input);
  const blocked = preflightError(surface, rawSource, stopped, signal);
  if (blocked) return blocked;
  const combined = signal ? AbortSignal.any([pluginSignal, signal]) : pluginSignal;
  try {
    const { document, source } = await resolveDocument(input, sources, combined);
    const opts =
      input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs, signal: combined } : { signal: combined };
    const rendered = await renderArchifyDocument(document, opts);
    return Object.freeze({
      format: "archify" as const,
      status: "ok" as const,
      surface,
      source,
      mimeType: "text/html" as const,
      html: rendered.html,
      ...(rendered.svg !== undefined ? { svg: rendered.svg } : {}),
      diagnostics: Object.freeze([]),
    });
  } catch (err) {
    return errorOutput(surface, rawSource, "ARCHIFY_RENDER_ERROR", err instanceof Error ? err.message : String(err));
  }
}

export function createArchify(): Plugin {
  return {
    manifest: {
      id: "archify",
      requires: [],
      optional: [operations.name, graphReaderToken.name],
      provides: [archifyRenderer.name],
      description: "Archify diagram renderer (category: renderer)",
    },
    setup(ctx) {
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
      });
      const sources: ArchifySources = {
        getGraph: () => ctx.get(graphReaderToken),
        getOps: () => ctx.get(operations),
      };
      const service: Renderer = Object.freeze({
        metadata: METADATA,
        render: (input: RenderInput, signal?: AbortSignal) =>
          renderOne(input, sources, () => stopped || ctx.signal.aborted, ctx.signal, signal),
      });
      ctx.provide(archifyRenderer, service);
    },
  };
}
