import { z } from "zod";
import { jsonObject, type JsonValue } from "@madarch/contract-ui";

export type ChartKind = "heatmap" | "calendar" | "activity" | "sparkline" | "sunburst" | "treemap";

export interface ChartRow {
  readonly label: string;
  readonly value: number;
}
export interface ChartNode {
  readonly label: string;
  readonly value?: number;
  readonly children?: readonly ChartNode[];
}
export interface ChartDay {
  readonly date: string;
  readonly count: number;
}
export interface ChartMatrix {
  readonly rows: readonly string[];
  readonly cols: readonly string[];
  readonly values: readonly (readonly number[])[];
}
export interface ChartSpec {
  readonly kind: ChartKind;
  readonly title: string;
  readonly rows: readonly ChartRow[];
  readonly nodes: readonly ChartNode[];
  readonly values: readonly number[];
  readonly days: readonly ChartDay[];
  readonly matrix: ChartMatrix | null;
  readonly width?: number;
  readonly height?: number;
  readonly printValues: boolean;
  readonly depth: number;
}
const KINDS: ReadonlySet<string> = new Set(["heatmap", "calendar", "activity", "sparkline", "sunburst", "treemap"]);
const array = (v: JsonValue | undefined): v is readonly JsonValue[] => Array.isArray(v);
const str = (v: JsonValue | undefined): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const num = (v: JsonValue | undefined): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const strings = (v: JsonValue | undefined): readonly string[] =>
  array(v) ? v.filter((item): item is string => typeof item === "string") : [];
const numbers = (v: JsonValue | undefined): readonly number[] =>
  array(v) ? v.map(num).filter((item): item is number => item !== undefined) : [];
function kindOf(v: JsonValue | undefined): ChartKind {
  return typeof v === "string" && KINDS.has(v) ? (v as ChartKind) : "heatmap";
}
function parseRows(v: JsonValue | undefined): readonly ChartRow[] {
  if (!array(v)) return [];
  return v.flatMap((item) => {
    const row = jsonObject(item);
    const label = str(row?.label);
    const value = num(row?.value);
    return label !== undefined && value !== undefined ? [{ label, value }] : [];
  });
}
function parseNode(v: JsonValue | undefined): ChartNode | undefined {
  const node = jsonObject(v);
  const label = str(node?.label);
  if (!label) return undefined;
  const value = num(node?.value);
  const children = array(node?.children)
    ? node.children.map(parseNode).filter((c): c is ChartNode => c !== undefined)
    : [];
  return {
    label,
    ...(value === undefined ? {} : { value }),
    ...(children.length === 0 ? {} : { children }),
  };
}
function parseNodes(v: JsonValue | undefined): readonly ChartNode[] {
  return array(v) ? v.map(parseNode).filter((n): n is ChartNode => n !== undefined) : [];
}
function parseDays(v: JsonValue | undefined): readonly ChartDay[] {
  if (!array(v)) return [];
  return v.flatMap((item) => {
    const day = jsonObject(item);
    const date = str(day?.date);
    const count = num(day?.count);
    return date !== undefined && count !== undefined ? [{ date, count }] : [];
  });
}
function parseMatrix(v: JsonValue | undefined): ChartMatrix | null {
  const m = jsonObject(v);
  if (!m) return null;
  const rows = strings(m.rows);
  const cols = strings(m.cols);
  if (rows.length === 0 || cols.length === 0) return null;
  const values = array(m.values) ? m.values.map(numbers) : [];
  return { rows, cols, values };
}
function size(v: JsonValue | undefined): number | undefined {
  const n = num(v);
  return n !== undefined && n > 0 && n <= 2000 ? n : undefined;
}
export function parseSpec(source: string): ChartSpec {
  let raw: JsonValue;
  try {
    raw = z.json().parse(JSON.parse(source));
  } catch {
    raw = {};
  }
  const obj = jsonObject(raw) ?? {};
  const width = size(obj.width);
  const height = size(obj.height);
  return {
    kind: kindOf(obj.kind),
    title: str(obj.title) ?? "",
    rows: parseRows(obj.rows),
    nodes: parseNodes(obj.nodes),
    values: numbers(obj.values),
    days: parseDays(obj.days),
    matrix: parseMatrix(obj.matrix),
    printValues: obj.printValues === true,
    depth: Math.max(1, Math.min(3, Math.round(num(obj.depth) ?? 2))),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  };
}
