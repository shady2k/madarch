import type {
  QueryFilter,
  QueryFilterGroup,
  QueryFilterLeaf,
  QuerySort,
  ViewDensity,
  ViewDisplayMode,
  ViewSpec,
} from "./view.ts";
import { DENSITIES, DISPLAY_MODES, LEAF_OPS, MAX_FILTER_DEPTH } from "./view.ts";
import { isJsonValue, isPlainRecord, nonEmptyString } from "./validate.ts";

type ViewValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly ViewValue[]
  | { readonly [key: string]: ViewValue };
type ViewRecord = Readonly<Record<string, ViewValue>>;
function includes<T extends string>(values: readonly T[], value: ViewValue): value is T {
  return (values as readonly ViewValue[]).includes(value);
}

export function parseQuerySort(raw: unknown): QuerySort | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const field = nonEmptyString(raw.field);
  const direction = raw.direction;
  if (!field || (direction !== "asc" && direction !== "desc")) return undefined;
  return { field, direction };
}

function parseFilterGroup(op: "and" | "or", rawItems: ViewValue, depth: number): QueryFilterGroup | undefined {
  if (!Array.isArray(rawItems)) return undefined;
  const items: QueryFilter[] = [];
  for (const entry of rawItems as readonly ViewValue[]) {
    const parsed = parseQueryFilter(entry, depth - 1);
    if (!parsed) return undefined;
    items.push(parsed);
  }
  return { op, items };
}

function parseFilterLeaf(op: string, raw: ViewRecord): QueryFilterLeaf | undefined {
  if (!includes(LEAF_OPS, op)) return undefined;
  const field = nonEmptyString(raw.field);
  if (!field) return undefined;
  if (raw.value !== undefined && !isJsonValue(raw.value)) return undefined;
  return { op, field, ...(raw.value !== undefined ? { value: raw.value } : {}) };
}

export function parseQueryFilter(raw: unknown, depth = MAX_FILTER_DEPTH): QueryFilter | undefined {
  if (depth < 0 || !isPlainRecord(raw) || typeof raw.op !== "string") return undefined;
  if (raw.op === "and" || raw.op === "or") return parseFilterGroup(raw.op, raw.items as ViewValue, depth);
  return parseFilterLeaf(raw.op, raw as ViewRecord);
}

function parseStringList(raw: ViewValue): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  return out.length === raw.length ? out : undefined;
}

function parseOptional<T>(
  raw: ViewValue,
  parse: (v: ViewValue) => T | undefined,
): { readonly ok: boolean; readonly val?: T } {
  if (raw === undefined) return { ok: true };
  const val = parse(raw);
  return val !== undefined ? { ok: true, val } : { ok: false };
}

const parseMode = (v: ViewValue): ViewDisplayMode | undefined => (includes(DISPLAY_MODES, v) ? v : undefined);
const parseDensity = (v: ViewValue): ViewDensity | undefined => (includes(DENSITIES, v) ? v : undefined);

type ViewParsed = ViewValue | QuerySort | QueryFilter;
const VIEW_SPEC_PARSERS: readonly (readonly [keyof ViewSpec, (v: ViewValue) => ViewParsed])[] = [
  ["display", parseMode],
  ["density", parseDensity],
  ["columns", parseStringList],
  ["hiddenColumns", parseStringList],
  ["sort", parseQuerySort],
  ["filter", parseQueryFilter],
  ["groupBy", nonEmptyString],
];

export function parseViewSpec(raw: unknown): ViewSpec | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: Record<string, ViewParsed> = {};
  for (const [key, parse] of VIEW_SPEC_PARSERS) {
    const res = parseOptional(raw[key] as ViewValue, parse);
    if (!res.ok) return undefined;
    if (res.val !== undefined) out[key] = res.val;
  }
  return out as ViewSpec;
}
