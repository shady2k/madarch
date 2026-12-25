import { readProvenance, record, type UiComponentContext } from "@madarch/contract-ui";

interface ProvenanceInfo {
  readonly source: string;
  readonly commit: string;
  readonly verifiedAt: string;
  readonly freshness: string;
  readonly term?: string;
  readonly definition?: string;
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
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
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
    return findDefinition(await ctx.invoke(operationName, {}, ctx.signal), term, titleField, idField);
  } catch {
    return "";
  }
}
