import { localization } from "@madarch/contract-i18n";
import { readProvenance, record, type UiComponentContext } from "@madarch/contract-ui";

interface ProvenanceInfo {
  readonly source: string;
  readonly commit: string;
  readonly verifiedAt: string;
  readonly freshness: string;
  readonly term?: string;
  readonly definition?: string;
}

export interface ProvenancePart {
  readonly label: string;
  readonly href?: string;
  readonly hint?: string;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return value;
}

function readRowPart(row: Record<string, unknown>): ProvenancePart | undefined {
  const label = nonEmptyString(row.label);
  if (label === undefined) return undefined;
  const part: { label: string; href?: string; hint?: string } = { label };
  const href = nonEmptyString(row.href);
  if (href !== undefined) part.href = href;
  const hint = nonEmptyString(row.hint);
  if (hint !== undefined) part.hint = hint;
  return part;
}

function readPart(raw: unknown): ProvenancePart | undefined {
  if (typeof raw === "string") {
    return nonEmptyString(raw) === undefined ? undefined : { label: raw };
  }
  const row = record(raw);
  return row ? readRowPart(row) : undefined;
}

export function extractProvenanceParts(ctx: UiComponentContext): readonly ProvenancePart[] | undefined {
  const data = record(ctx.data);
  const sources = [ctx.props ? record(ctx.props) : undefined, data ? record(data.provenance) : undefined, data];
  for (const source of sources) {
    if (!Array.isArray(source?.parts)) continue;
    const parts = source.parts.flatMap((raw) => {
      const part = readPart(raw);
      return part === undefined ? [] : [part];
    });
    if (parts.length > 0) return parts;
  }
  return undefined;
}

function resolveFreshness(explicit: string, commit: string, verifiedAt: string): string {
  if (explicit) return explicit;
  return commit || verifiedAt ? "recorded" : "unknown";
}

export function extractProvenance(ctx: UiComponentContext): ProvenanceInfo {
  const data = record(ctx.data);
  const sources = [ctx.props ? record(ctx.props) : undefined, data ? record(data.provenance) : undefined, data];
  const { source, commit, verifiedAt, term, definition, freshness: explicit } = readProvenance(sources);
  const freshness = resolveFreshness(explicit, commit, verifiedAt);
  return {
    source,
    commit,
    verifiedAt,
    freshness,
    ...(term ? { term } : {}),
    ...(definition ? { definition } : {}),
  };
}

export function shortCommit(commit: string): string {
  return commit.length <= 12 ? commit : commit.slice(0, 12);
}

export function formatVerifiedAt(value: string): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(localization()?.language(), { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function rowMatches(row: Record<string, unknown>, term: string, titleField: string | undefined, idField: string) {
  return row.term === term || (titleField !== undefined && row[titleField] === term) || row[idField] === term;
}

function findDefinition(raw: unknown, term: string, titleField?: string, idField = "id"): string {
  const items: unknown = record(raw)?.items ?? raw;
  if (!Array.isArray(items)) return "";
  const match = items.map((item) => record(item)).find((row) => row && rowMatches(row, term, titleField, idField));
  const def = match?.definition;
  return typeof def === "string" && def.trim() ? def.trim() : "";
}

function glossaryFields(op: UiComponentContext["operations"][number]) {
  const col = op.collection;
  if (!col) return { titleField: undefined, idField: "id" };
  const detail = col.detail;
  return { titleField: detail?.titleField ?? col.titleField ?? col.columns[0], idField: detail?.idField ?? "id" };
}

export async function lookupGlossaryTerm(
  ctx: UiComponentContext,
  term: string,
  operationName: string,
): Promise<string> {
  const op = ctx.operations.find((candidate) => candidate.name === operationName);
  if (!op) return "";
  const { titleField, idField } = glossaryFields(op);
  try {
    const response = op.entityType
      ? await ctx.invoke("graph.search", { type: op.entityType, query: term, offset: 0 }, ctx.signal)
      : await ctx.invoke(operationName, {}, ctx.signal);
    return findDefinition(response, term, titleField, idField);
  } catch {
    return "";
  }
}
