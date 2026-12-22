import { record } from "@madarch/contract-ui";

export interface FacetGroup {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
}

export type FilterState = { readonly query: string; readonly facets: Readonly<Record<string, string>> };

function parseOption(raw: unknown) {
  if (typeof raw === "string") return [{ value: raw, label: raw }];
  const option = record(raw);
  return typeof option?.value === "string" && typeof option.label === "string"
    ? [{ value: option.value, label: option.label }]
    : [];
}

function parseFacetGroup(raw: unknown): FacetGroup | undefined {
  const row: Partial<Record<keyof FacetGroup, unknown>> | undefined = record(raw);
  if (!row || typeof row.id !== "string" || typeof row.label !== "string") return undefined;
  const options = Array.isArray(row.options) ? row.options.flatMap(parseOption) : [];
  return { id: row.id, label: row.label, options };
}

export function readGroups(raw: unknown): readonly FacetGroup[] {
  return Array.isArray(raw) ? raw.map(parseFacetGroup).filter((g): g is FacetGroup => g !== undefined) : [];
}
