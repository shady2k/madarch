import { archifyPreviewInput } from "./archify-preview.operation-schemas.ts";
import {
  OperationDiagnosticError,
  operationRegistry,
  type OperationDiagnosticCode,
} from "@madarch/contract-operations";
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

export interface ArchifyDiagnosticSummary {
  readonly code: OperationDiagnosticCode;
  readonly message: string;
}

const ARCHIFY_DIAGNOSTIC_RULES: readonly {
  readonly match: string;
  readonly summary: ArchifyDiagnosticSummary;
}[] = [
  {
    match: "component-label-overflow",
    summary: { code: "render_failed", message: "Component label does not fit inside its box" },
  },
  {
    match: "non-finite-component-geometry",
    summary: { code: "render_failed", message: "Invalid component geometry in Archify diagram" },
  },
  {
    match: "invalid-component-size",
    summary: { code: "render_failed", message: "Invalid component size in Archify diagram" },
  },
  {
    match: "header-text-capacity",
    summary: { code: "render_failed", message: "Header text does not fit inside ERD element" },
  },
  {
    match: "attribute-text-capacity",
    summary: { code: "render_failed", message: "Attribute text does not fit inside ERD element" },
  },
  {
    match: "domain-not-drawn",
    summary: { code: "render_failed", message: "ERD domain could not be laid out" },
  },
  {
    match: "repository-evidence",
    summary: {
      code: "preview_source_rejected",
      message: "Repository evidence is not supported by diagram previews",
    },
  },
  {
    match: "Archify renderer produced no output file",
    summary: { code: "render_output_missing", message: "Archify renderer produced no output file" },
  },
  {
    match: "Vendored archify renderer not found",
    summary: { code: "render_unavailable", message: "Archify renderer is unavailable" },
  },
  {
    match: "Archify renderer entry not found",
    summary: { code: "render_unavailable", message: "Archify renderer is unavailable" },
  },
  {
    match: "Archify JSON source must be an object",
    summary: { code: "preview_source_rejected", message: "Archify source must be a valid JSON object" },
  },
  {
    match: "Archify input requires",
    summary: { code: "preview_source_rejected", message: "Archify source is required" },
  },
  {
    match: "timed out",
    summary: { code: "render_timeout", message: "Archify rendering timed out" },
  },
];

const ARCHIFY_CODE_SUMMARIES: Readonly<Record<string, ArchifyDiagnosticSummary>> = {
  RENDERER_STOPPED: { code: "render_unavailable", message: "Archify renderer is unavailable" },
  ABORTED: { code: "render_timeout", message: "Archify rendering was aborted" },
};

const DEFAULT_ARCHIFY_FAILURE: ArchifyDiagnosticSummary = {
  code: "render_failed",
  message: "Archify rendering failed",
};

/** Maps raw renderer diagnostics to fixed safe messages without leaking stderr, labels, or IDs. */
export function classifyArchifyRenderFailure(diagnostic?: {
  readonly code?: string;
  readonly message?: string;
}): ArchifyDiagnosticSummary {
  const byCode = diagnostic?.code ? ARCHIFY_CODE_SUMMARIES[diagnostic.code] : undefined;
  if (byCode) return byCode;
  const rawMessage = diagnostic?.message ?? "";
  for (const rule of ARCHIFY_DIAGNOSTIC_RULES) {
    if (rawMessage.includes(rule.match)) return rule.summary;
  }
  return DEFAULT_ARCHIFY_FAILURE;
}

function parsePreviewModel(source: string): {
  meta?: { repository?: unknown };
  entities?: unknown;
  components?: unknown;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new OperationDiagnosticError("preview_source_rejected", "Archify source must be a valid JSON object");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OperationDiagnosticError("preview_source_rejected", "Archify source must be a valid JSON object");
  }
  return parsed as {
    meta?: { repository?: unknown };
    entities?: unknown;
    components?: unknown;
  };
}

function validatePreviewSource(source: string): void {
  const model = parsePreviewModel(source);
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
              name: "archify.preview",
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
                  throw new OperationDiagnosticError(summary.code, summary.message);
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
