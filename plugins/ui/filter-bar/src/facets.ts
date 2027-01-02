import { record } from "@madarch/contract-ui";

export interface FacetGroup {
  readonly id: string;
  readonly label: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly multi?: boolean;
  readonly allSelectedLabel?: string;
}

export type FilterState = { readonly query: string; readonly facets: Readonly<Record<string, string>> };

function parseOption(raw: string | object) {
  if (typeof raw === "string") return [{ value: raw, label: raw }];
  const option = record(raw);
  return typeof option?.value === "string" && typeof option.label === "string"
    ? [{ value: option.value, label: option.label }]
    : [];
}

function parseOptions(rows: readonly (string | object)[]) {
  return rows.flatMap((entry) => {
    if (typeof entry === "string") return parseOption(entry);
    const option = record(entry);
    return option ? parseOption(option) : [];
  });
}

function parseFacetGroup(raw: object): FacetGroup | undefined {
  const row = record(raw);
  if (!row || typeof row.id !== "string" || typeof row.label !== "string") return undefined;
  return {
    id: row.id,
    label: row.label,
    options: parseOptions(Array.isArray(row.options) ? row.options : []),
    ...(row.multi === true ? { multi: true } : {}),
    ...(typeof row.allSelectedLabel === "string" ? { allSelectedLabel: row.allSelectedLabel } : {}),
  };
}

export function isFacetActive(value: string | undefined, option: string, multi?: boolean): boolean {
  if (!value) return false;
  return multi ? value.split(",").filter(Boolean).includes(option) : value === option;
}

export function toggleFacetValue(value: string | undefined, option: string, multi?: boolean): string {
  if (!multi) return value === option ? "" : option;
  const set = new Set((value ?? "").split(",").filter(Boolean));
  if (set.has(option)) set.delete(option);
  else set.add(option);
  return [...set].join(",");
}

export function readGroups(rows: object | null | undefined): readonly FacetGroup[] {
  if (!Array.isArray(rows)) return [];
  return rows.map(parseFacetGroup).filter((g): g is FacetGroup => g !== undefined);
}
