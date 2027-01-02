import { z } from "zod";
import { type JsonValue } from "@madarch/contract-object";
import { createHash } from "node:crypto";
import { archifyBridgeScript } from "./activation-bridge.ts";
import type { Plugin } from "@madarch/plugin-api";
import { archifyRenderer } from "@madarch/contract-renderer";
import type { RenderInput, RenderOutput, Renderer, RendererMetadata } from "@madarch/contract-renderer";
import { buildArchitectureDocument, buildErdDocument } from "./document.ts";
import { isArchifyJsonObject, renderArchifyDocument } from "./engine.ts";
import { uiPlugin, type UiToken } from "@madarch/contract-ui";

export const archifyBridgeHash = createHash("sha256").update(archifyBridgeScript).digest("base64");

export const archifyUi: UiToken = { name: "ui.renderer.archify", version: "1.0.0" };
export function createArchifyUi() {
  return uiPlugin(archifyUi, {
    slot: "renderer",
    version: "1.0.0",
    entry: new URL("./browser.ts", import.meta.url).pathname,
    formats: ["archify", "archify-erd"],
  });
}

const METADATA: RendererMetadata = Object.freeze({
  id: "archify",
  category: "renderer",
  format: "archify",
  engine: "archify",
});

function errorOutput(surface: "card" | "markdown", source: string, code: string, message: string): RenderOutput {
  return Object.freeze({
    format: "archify" as const,
    status: "error" as const,
    surface,
    source,
    diagnostics: Object.freeze([Object.freeze({ severity: "error" as const, code, message })]),
  });
}

const jsonDocumentObject = z.custom<object>(
  (value) => typeof value === "object" && value !== null && !Array.isArray(value),
);

function parseJsonDocument(raw: string): Readonly<Record<string, JsonValue>> {
  const result = jsonDocumentObject.safeParse(JSON.parse(raw));
  if (!result.success) {
    throw new Error("Archify JSON source must be an object");
  }
  const parsed = result.data;
  if (!isArchifyJsonObject(parsed)) throw new Error("Archify document must be a JSON object");
  return parsed;
}

function resolveDocument(input: RenderInput): {
  readonly document: Readonly<Record<string, JsonValue>>;
  readonly source: string;
} {
  if (typeof input.source === "string") return { document: parseJsonDocument(input.source), source: input.source };
  if (input.erd) {
    const doc = buildErdDocument(input.erd, input.language);
    return { document: doc, source: JSON.stringify(doc) };
  }
  if (input.nodes) {
    const doc = buildArchitectureDocument(
      input.nodes,
      input.edges ?? [],
      input.title ?? "Architecture",
      input.language,
    );
    return { document: doc, source: JSON.stringify(doc) };
  }
  throw new Error("Archify input requires source, erd, or nodes");
}

function initialSource(input: RenderInput): string {
  if (typeof input.source === "string") return input.source;
  if (input.erd) return JSON.stringify(input.erd);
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
    const { document, source } = resolveDocument(input);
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
      version: "0.1.0",
      id: "archify",
      requires: [],
      provides: [archifyRenderer],
    },
    setup(ctx) {
      let stopped = false;
      ctx.effect(() => () => {
        stopped = true;
      });
      const service: Renderer = Object.freeze({
        metadata: METADATA,
        render: (input: RenderInput, signal?: AbortSignal) =>
          renderOne(input, () => stopped || ctx.signal.aborted, ctx.signal, signal),
      });
      ctx.provide(archifyRenderer, service);
    },
  };
}
