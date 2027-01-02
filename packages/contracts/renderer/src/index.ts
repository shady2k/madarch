import { defineOperation } from "@madarch/contract-operations";
import type { ServiceToken } from "@madarch/plugin-api";

export const archifyPreviewOperation = defineOperation<{ readonly source: string }, { readonly html: string }>(
  "archify.preview",
  (raw) => {
    if (!raw || typeof raw !== "object" || !("html" in raw) || typeof raw.html !== "string") {
      throw new Error("Invalid Archify preview response");
    }
    return { html: raw.html };
  },
);

export const likec4PreviewOperation = defineOperation<{ readonly source: string }, object | undefined>(
  "likec4.preview",
  (raw) => {
    if (!raw || typeof raw !== "object" || !("status" in raw) || raw.status !== "ok") return undefined;
    if (!("model" in raw) || !raw.model || typeof raw.model !== "object") return undefined;
    return raw.model;
  },
);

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
  readonly href?: string;
  readonly title?: string;
  readonly dashed?: boolean;
  readonly both?: boolean;
}

export interface ErdAttribute {
  readonly name: string;
  readonly type?: string;
  readonly key?: readonly string[];
  readonly references?: string;
  readonly nullable?: boolean;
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

interface SequenceParticipant {
  readonly id: string;
  readonly label: string;
  readonly href?: string;
  readonly title?: string;
}

interface SequenceStep {
  readonly id: string;
  readonly order: number;
  readonly from: string;
  readonly to: string;
  readonly label: string;
  readonly href?: string;
  readonly title?: string;
}

interface SequenceDocument {
  readonly participants: readonly SequenceParticipant[];
  readonly steps: readonly SequenceStep[];
}

export interface RenderInput {
  readonly format: DiagramFormat;
  readonly surface?: RenderSurface;
  readonly source?: string;
  readonly erd?: ErdDocument;
  readonly sequence?: SequenceDocument;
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
  /** Structured Mermaid renders annotate bound SVG elements with data-diagram-id, data-diagram-href and data-diagram-title. */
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

export const renderer: ServiceToken<RendererRegistry> = { name: "renderer", version: "1.0.0" };
export const mermaidRenderer: ServiceToken<Renderer> = { name: "renderer.mermaid", version: "1.0.0" };
export const likec4Renderer: ServiceToken<Renderer> = { name: "renderer.likec4", version: "1.0.0" };
export const archifyRenderer: ServiceToken<Renderer> = { name: "renderer.archify", version: "1.0.0" };
