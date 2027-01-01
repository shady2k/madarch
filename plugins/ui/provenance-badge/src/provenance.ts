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

function stringField(row: object, key: "label" | "href" | "hint"): string | undefined {
  const value = record(row)?.[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function readRowPart(row: object): ProvenancePart | undefined {
  const label = stringField(row, "label");
  if (label === undefined) return undefined;
  const href = stringField(row, "href");
  const hint = stringField(row, "hint");
  return { label, ...(href ? { href } : {}), ...(hint ? { hint } : {}) };
}

export function extractProvenanceParts(ctx: UiComponentContext): readonly ProvenancePart[] | undefined {
  const data = record(ctx.data);
  const sources = [ctx.props ? record(ctx.props) : undefined, data ? record(data.provenance) : undefined, data];
  for (const source of sources) {
    if (!Array.isArray(source?.parts)) continue;
    const parts = source.parts.flatMap((raw) => {
      if (typeof raw === "string") return raw.trim() ? [{ label: raw }] : [];
      const row = record(raw);
      const part = row ? readRowPart(row) : undefined;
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

function findDefinition(items: readonly object[], term: string, titleField?: string, idField = "id"): string {
  const match = items
    .map(record)
    .find(
      (row) =>
        row && (row.term === term || (titleField !== undefined && row[titleField] === term) || row[idField] === term),
    );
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
    const items = record(response)?.items ?? response;
    const rows = Array.isArray(items)
      ? items.flatMap((item) => {
          const row = record(item);
          return row ? [row] : [];
        })
      : [];
    return findDefinition(rows, term, titleField, idField);
  } catch {
    return "";
  }
}
