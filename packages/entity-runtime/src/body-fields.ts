import type { EntitySchema } from "./schema.ts";

export interface BodyFieldEntry {
  readonly field: string;
  readonly format: "markdown" | "plain";
}

/**
 * Derive default bodyFields purely from structural schema metadata so entity
 * runtime stays free of domain-specific names and types without custom
 * presentation blocks still render their summary content instead of an empty body.
 */
export function deriveBodyFields(s: EntitySchema): readonly BodyFieldEntry[] {
  const summary = s.summaryField;
  if (!summary || summary === s.titleField) return Object.freeze([]);
  if (s.idPrefix && summary === "identifier") return Object.freeze([]);
  const rule = s.fields[summary];
  if (!rule || rule.technical || rule.type !== "text") return Object.freeze([]);
  return Object.freeze([Object.freeze({ field: summary, format: "markdown" as const })]);
}

export function resolvePresentation(s: EntitySchema): Readonly<Record<string, unknown>> {
  const existing = s.presentation;
  const declared = existing?.["bodyFields"];
  if (existing && Array.isArray(declared) && declared.length > 0) return structuredClone(existing);
  const bodyFields = deriveBodyFields(s);
  return Object.freeze({
    ...(existing ? structuredClone(existing) : {}),
    version: "1.0.0",
    acceptsBlocks: typeof existing?.["acceptsBlocks"] === "boolean" ? existing["acceptsBlocks"] : true,
    bodyFields,
  });
}
