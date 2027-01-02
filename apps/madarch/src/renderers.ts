import { z } from "zod";
import { archifyPreviewInput } from "./archify-preview.operation-schemas.ts";
import {
  OperationDiagnosticError,
  operationDiagnosticMessages,
  operationRegistry,
  type OperationDiagnosticCode,
  type OperationDiagnosticId,
} from "@madarch/contract-operations";
import type { Plugin } from "@madarch/plugin-api";
import {
  archifyPreviewOperation,
  likec4PreviewOperation,
  archifyRenderer,
  likec4Renderer,
  mermaidRenderer,
  renderer,
} from "@madarch/contract-renderer";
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

export interface ArchifyDiagnosticSummary {
  readonly diagnosticId: OperationDiagnosticId;
  readonly code: OperationDiagnosticCode;
  readonly message: string;
}

function summaryFor(diagnosticId: OperationDiagnosticId): ArchifyDiagnosticSummary {
  const entry = operationDiagnosticMessages[diagnosticId];
  return { diagnosticId, code: entry.code, message: entry.message };
}

const ARCHIFY_DIAGNOSTIC_RULES: readonly {
  readonly match: string;
  readonly diagnosticId: OperationDiagnosticId;
}[] = [
  { match: "component-label-overflow", diagnosticId: "render_label_overflow" },
  { match: "non-finite-component-geometry", diagnosticId: "render_invalid_geometry" },
  { match: "invalid-component-size", diagnosticId: "render_invalid_size" },
  { match: "header-text-capacity", diagnosticId: "render_header_capacity" },
  { match: "attribute-text-capacity", diagnosticId: "render_attribute_capacity" },
  { match: "domain-not-drawn", diagnosticId: "render_domain_layout" },
  { match: "repository-evidence", diagnosticId: "preview_repo_evidence_rejected" },
  { match: "Archify renderer produced no output file", diagnosticId: "render_output_missing" },
  { match: "Vendored archify renderer not found", diagnosticId: "render_unavailable" },
  { match: "Archify renderer entry not found", diagnosticId: "render_unavailable" },
  { match: "Archify JSON source must be an object", diagnosticId: "preview_invalid_source" },
  { match: "Archify input requires", diagnosticId: "preview_source_required" },
  { match: "timed out", diagnosticId: "render_timeout" },
];

const ARCHIFY_CODE_DIAGNOSTICS: Readonly<Record<string, OperationDiagnosticId>> = {
  RENDERER_STOPPED: "render_unavailable",
  ABORTED: "render_aborted",
};

/** Maps raw renderer diagnostics to closed-set diagnostic IDs without leaking stderr, labels, or IDs. */
export function classifyArchifyRenderFailure(diagnostic?: {
  readonly code?: string;
  readonly message?: string;
}): ArchifyDiagnosticSummary {
  const byCode = diagnostic?.code ? ARCHIFY_CODE_DIAGNOSTICS[diagnostic.code] : undefined;
  if (byCode) return summaryFor(byCode);
  const rawMessage = diagnostic?.message ?? "";
  for (const rule of ARCHIFY_DIAGNOSTIC_RULES) {
    if (rawMessage.includes(rule.match)) return summaryFor(rule.diagnosticId);
  }
  return summaryFor("render_failed");
}

const previewValueSchema = z.custom<string | number | boolean | null | object>(() => true);
const previewNodeSchema = z.object({ sources: previewValueSchema.optional() });
const previewModelSchema = z.object({
  meta: z.object({ repository: previewValueSchema.optional() }).optional(),
  entities: z.array(previewNodeSchema).optional(),
  components: z.array(previewNodeSchema).optional(),
});
type PreviewModel = z.infer<typeof previewModelSchema>;

function parsePreviewModel(source: string): PreviewModel {
  try {
    const parsed = previewModelSchema.safeParse(JSON.parse(source) as unknown);
    if (parsed.success) return parsed.data;
  } catch {
    // fall through to diagnostic error
  }
  throw new OperationDiagnosticError("preview_invalid_source");
}

function validatePreviewSource(source: string): void {
  const model = parsePreviewModel(source);
  if (
    model.meta?.repository ||
    [model.entities, model.components].some((nodes) => nodes?.some((node) => "sources" in node))
  ) {
    throw new OperationDiagnosticError("preview_repo_evidence_rejected");
  }
}

const ARCHIFY_PREVIEW_LOCALES = {
  en: { title: "Archify diagram preview" },
  ru: { title: "Предпросмотр диаграммы Archify" },
};

export function archifyPreview(): Plugin {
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
              name: archifyPreviewOperation.name,
              description: "Render an Archify diagram preview",
              locales: ARCHIFY_PREVIEW_LOCALES,
              permission: "diagram.read",
              scope: "workspace",
              mode: "read",
              inputSchema: archifyPreviewInput,
              async handler(input, context) {
                const source = (input as { source: string }).source;
                validatePreviewSource(source);
                const result = await engine.render({ format: "archify", source, timeoutMs: 5000 }, context.signal);
                if (result.status !== "ok" || !result.html) {
                  const summary = classifyArchifyRenderFailure(result.diagnostics[0]);
                  throw new OperationDiagnosticError(summary.diagnosticId);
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
              name: likec4PreviewOperation.name,
              description: "Render an LikeC4 diagram preview",
              locales: { en: { title: "LikeC4 diagram preview" }, ru: { title: "Предпросмотр диаграммы LikeC4" } },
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
