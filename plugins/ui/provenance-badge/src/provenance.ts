import { PROVENANCE_FIELDS, record, type UiComponentContext } from "@madarch/contract-ui";

interface ProvenanceInfo {
  readonly source: string;
  readonly commit: string;
  readonly verifiedAt: string;
  readonly freshness: string;
  readonly term?: string;
  readonly definition?: string;
}

function readStr(sources: readonly (Record<string, unknown> | undefined)[], keys: readonly string[]): string {
  for (const src of sources) {
    if (!src) continue;
    for (const key of keys) {
      const val = src[key];
      if (typeof val === "string" && val.trim()) return val.trim();
    }
  }
  return "";
}

function resolveFreshness(explicit: string, commit: string, verifiedAt: string): string {
  if (explicit) return explicit;
  return commit || verifiedAt ? "recorded" : "unknown";
}

export function extractProvenance(ctx: UiComponentContext): ProvenanceInfo {
  const data = record(ctx.data);
  const sources = [ctx.props ? record(ctx.props) : undefined, data ? record(data.provenance) : undefined, data];
  const source = readStr(sources, [PROVENANCE_FIELDS.source]);
  const commit = readStr(sources, [PROVENANCE_FIELDS.commit]);
  const verifiedAt = readStr(sources, [PROVENANCE_FIELDS.verifiedAt, PROVENANCE_FIELDS.legacyVerifiedAt]);
  const freshness = resolveFreshness(readStr(sources, ["freshness"]), commit, verifiedAt);
  const term = readStr(sources, ["term"]);
  const definition = readStr(sources, ["definition"]);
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
