import { record, type UiComponentContext } from "@madarch/contract-ui";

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
  const source = readStr(sources, ["source"]);
  const commit = readStr(sources, ["commit"]);
  const verifiedAt = readStr(sources, ["verifiedAt", "verified_at"]);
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

function findDefinition(raw: unknown, term: string): string {
  const items: unknown = record(raw)?.items ?? raw;
  if (!Array.isArray(items)) return "";
  const match = items
    .map((item) => record(item))
    .find((row) => row && (row.term === term || row.title === term || row.id === term));
  const def = match?.definition;
  return typeof def === "string" && def.trim() ? def.trim() : "";
}

export async function lookupGlossaryTerm(
  ctx: UiComponentContext,
  term: string,
  operationName: string,
): Promise<string> {
  if (!ctx.operations.some((op) => op.name === operationName)) return "";
  try {
    return findDefinition(await ctx.invoke(operationName, {}, ctx.signal), term);
  } catch {
    return "";
  }
}
