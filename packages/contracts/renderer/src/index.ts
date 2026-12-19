import type { ServiceToken } from "@madarch/plugin-api";

export type DiagramFormat = "mermaid" | "likec4" | "archify";
export type RenderSurface = "card" | "markdown";

export interface GraphNodeData {
  readonly id: string;
  readonly kind: string;
  readonly label: string;
  readonly parent?: string;
  readonly title?: string;
  readonly href?: string;
  readonly technology?: string;
}

export interface GraphEdgeData {
  readonly id?: string;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly dashed?: boolean;
  readonly both?: boolean;
}

export interface GraphDiagramQuery {
  readonly graphId: string;
  readonly subject: string;
  readonly revision: string;
  readonly entityId?: string;
  readonly depth?: number;
  readonly limit?: number;
  readonly cursor?: string;
  readonly operationName?: string;
  readonly language?: string;
  readonly title?: string;
}

export interface ErdAttribute {
  readonly name: string;
  readonly type?: string;
  readonly key?: readonly string[];
  readonly references?: string;
}

export interface ErdEntity {
  readonly id: string;
  readonly label: string;
  readonly attributes: readonly ErdAttribute[];
}

export interface ErdRelationship {
  readonly from: string;
  readonly to: string;
  readonly fromCardinality?: "one" | "many";
  readonly toCardinality?: "one" | "many";
  readonly fromOptional?: boolean;
  readonly toOptional?: boolean;
  readonly label?: string;
}

export interface ErdDocument {
  readonly title?: string;
  readonly entities: readonly ErdEntity[];
  readonly relationships: readonly ErdRelationship[];
}

export interface RenderInput {
  readonly format: DiagramFormat;
  readonly surface?: RenderSurface;
  readonly source?: string;
  readonly graph?: GraphDiagramQuery;
  readonly erd?: ErdDocument;
  readonly nodes?: readonly GraphNodeData[];
  readonly edges?: readonly GraphEdgeData[];
  readonly title?: string;
  readonly language?: string;
  readonly theme?: "light" | "dark";
  readonly timeoutMs?: number;
}

export interface RenderDiagnostic {
  readonly severity: "info" | "warning" | "error";
  readonly code: string;
  readonly message: string;
}

export interface RenderOutput {
  readonly format: DiagramFormat;
  readonly status: "ok" | "unavailable" | "error";
  readonly surface: RenderSurface;
  readonly source: string;
  readonly mimeType?: "image/svg+xml" | "text/html" | "application/json";
  readonly svg?: string;
  readonly html?: string;
  readonly model?: unknown;
  readonly diagnostics: readonly RenderDiagnostic[];
}

export interface RendererMetadata {
  readonly id: string;
  readonly category: "renderer";
  readonly format: DiagramFormat;
  readonly engine: string;
}

export interface Renderer {
  readonly metadata: RendererMetadata;
  render(input: RenderInput, signal?: AbortSignal): Promise<RenderOutput>;
}

export interface RendererRegistry {
  list(): readonly RendererMetadata[];
  has(format: DiagramFormat): boolean;
  render(input: RenderInput, signal?: AbortSignal): Promise<RenderOutput>;
}

export const renderer: ServiceToken<RendererRegistry> = { name: "renderer.v1" };
export const mermaidRenderer: ServiceToken<Renderer> = { name: "renderer.mermaid.v1" };
export const likec4Renderer: ServiceToken<Renderer> = { name: "renderer.likec4.v1" };
export const archifyRenderer: ServiceToken<Renderer> = { name: "renderer.archify.v1" };

function fallbackSource(input: RenderInput): string {
  if (typeof input.source === "string") return input.source;
  if (input.erd) return JSON.stringify(input.erd);
  if (input.graph) return JSON.stringify(input.graph);
  if (input.nodes) return JSON.stringify({ nodes: input.nodes, edges: input.edges ?? [] });
  return "";
}

export function createRendererRegistry(renderers: readonly (Renderer | undefined)[]): RendererRegistry {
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
    if (!active) {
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
    return active.render({ ...input, surface }, signal);
  };
  return Object.freeze({ list, has, render });
}
