import {
  isJsonValue,
  parseQueryFilter,
  parseQuerySort,
  parseViewSpec,
  type JsonValue,
  type ObjectRef,
  type RelationScope,
  type QueryFilter,
  type QueryFilterLeaf,
  type QuerySort,
  type RowFieldMeta,
  type ViewSpec,
} from "@madarch/contract-object";
import type { OperationDescriptor } from "@madarch/contract-operations";
import { z } from "zod";

type Row = Readonly<Record<string, JsonValue>>;

const nonBlankText = z.string().refine((value) => value.trim().length > 0);
const trimmedText = nonBlankText.transform((value) => value.trim());
export const nonEmpty = (value: Parameters<typeof trimmedText.safeParse>[0]): string | undefined =>
  trimmedText.safeParse(value).data;

const toStr = (v: JsonValue | undefined): string =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

const isEmptyVal = (v: JsonValue | undefined): boolean =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

const LEAF_MATCHERS: Readonly<
  Record<QueryFilterLeaf["op"], (val: JsonValue | undefined, target: JsonValue | undefined) => boolean>
> = {
  "is-empty": (val) => isEmptyVal(val),
  "not-empty": (val) => !isEmptyVal(val),
  eq: (val, target) => val === target,
  neq: (val, target) => val !== target,
  in: (val, target) => Array.isArray(target) && target.includes(val ?? null),
  contains: (val, target) => toStr(val).toLowerCase().includes(toStr(target).toLowerCase()),
};

export function matchFilter(row: Row, filter: QueryFilter): boolean {
  if ("items" in filter) {
    return filter.op === "and"
      ? filter.items.every((item) => matchFilter(row, item))
      : filter.items.some((item) => matchFilter(row, item));
  }
  return LEAF_MATCHERS[filter.op](row[filter.field], filter.value);
}

export function matchSearch(row: Row, needle: string): boolean {
  if (!needle) return true;
  const lower = needle.toLowerCase();
  return Object.values(row).some((v) => toStr(v).toLowerCase().includes(lower));
}

export function compareRows(a: Row, b: Row, sort: QuerySort): number {
  const cmp = toStr(a[sort.field]).localeCompare(toStr(b[sort.field]), undefined, {
    numeric: true,
    sensitivity: "base",
  });
  return sort.direction === "desc" ? -cmp : cmp;
}

const rowCell = z
  .custom<JsonValue>((value) => isJsonValue(value))
  .optional()
  .catch(undefined);
const sourceRow = z.record(z.string(), rowCell).nullable().catch(null);
const sourceRows = z.array(sourceRow);
const sourcePage = z.object({
  items: sourceRows.optional().catch(undefined),
  total: z
    .custom<number>((value) => typeof value === "number")
    .optional()
    .catch(undefined),
});

export function decodeSourcePage(raw: Parameters<typeof sourcePage.safeParse>[0]): { rows: Row[]; total: number } {
  const page = sourcePage.safeParse(raw).data;
  const items = page?.items ?? sourceRows.safeParse(raw).data ?? [];
  const rows = items.flatMap((item) =>
    item === null
      ? []
      : [
          Object.fromEntries(
            Object.entries(item).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined),
          ),
        ],
  );
  return { rows, total: page?.total ?? rows.length };
}

const localeLabels = (col: OperationDescriptor["collection"]): Readonly<Record<string, string>> =>
  col?.locales?.ru ?? col?.locales?.en ?? {};

export function buildFields(desc: OperationDescriptor): RowFieldMeta[] {
  const col = desc.collection;
  const fieldMap = col?.fields ?? {};
  const baseCols = col?.columns ?? [];
  const labels = localeLabels(col);
  if (col?.fieldKeys)
    return col.fieldKeys.flatMap((key) => {
      const label = labels[`field-${key}`] ?? fieldMap[key];
      if (!label) return [];
      const localized = Object.entries(col.locales ?? {}).flatMap(([lang, messages]) => {
        const value = messages[`field-${key}`];
        return value ? [[lang, value] as const] : [];
      });
      return [{ key, label, labels: Object.fromEntries(localized), format: "text", sortable: true }];
    });
  return [...new Set([...baseCols, ...Object.keys(fieldMap)])]
    .filter((k) => k !== "entityType")
    .map((key) => ({
      key,
      label: labels[`field-${key}`] ?? fieldMap[key] ?? key,
      format: "text",
      sortable: true,
    }));
}

const parseIntBound = (raw: number | undefined, fb: number, min: number, max: number): number =>
  typeof raw === "number" && Number.isInteger(raw) && raw >= min ? Math.min(raw, max) : fb;

export interface QueryRowsInput {
  readonly id: string;
  readonly search: string;
  readonly offset: number;
  readonly limit: number;
  readonly settings?: ViewSpec;
  readonly contextRef?: ObjectRef;
  readonly relationScope?: RelationScope;
}

const objectRef = z.object({ id: nonBlankText, entityKind: nonBlankText });
const relationScope = z.object({ origin: objectRef, key: nonBlankText, direction: z.enum(["in", "out"]) });
const viewSettings = z.transform((value, ctx) => {
  const view = parseViewSpec(value);
  if (view) return view;
  ctx.addIssue({ code: "custom", message: "Invalid view settings" });
  return z.NEVER;
});
export const queryRowsRequest = z.object({
  id: trimmedText,
  search: z.string().trim().default(""),
  offset: z.number().optional(),
  limit: z.number().optional(),
  settings: viewSettings.optional(),
  contextRef: objectRef.optional(),
  relationScope: relationScope.optional(),
});

export function normalizeRowsInput(input: z.output<typeof queryRowsRequest>): QueryRowsInput {
  const { settings, relationScope, contextRef } = input;
  return {
    id: input.id,
    search: input.search,
    offset: parseIntBound(input.offset, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: parseIntBound(input.limit, 50, 1, 200),
    ...(settings ? { settings } : {}),
    ...(relationScope ? { relationScope } : {}),
    ...(contextRef ? { contextRef: { entityKind: contextRef.entityKind.trim(), id: contextRef.id.trim() } } : {}),
  };
}

const storedFilter = z.transform((value) => parseQueryFilter(value));
const storedSort = z.transform((value) => parseQuerySort(value));
const storedFieldText = nonBlankText;
function parseJsonField<T>(raw: Parameters<typeof storedFieldText.safeParse>[0], schema: z.ZodType<T>): T | undefined {
  const text = storedFieldText.safeParse(raw).data;
  if (text === undefined) return undefined;
  try {
    return schema.safeParse(JSON.parse(text) as unknown).data;
  } catch {
    return undefined;
  }
}

export const readStoredFilter = (raw: Parameters<typeof storedFieldText.safeParse>[0]) =>
  parseJsonField(raw, storedFilter);
export const readStoredSort = (raw: Parameters<typeof storedFieldText.safeParse>[0]) => parseJsonField(raw, storedSort);
