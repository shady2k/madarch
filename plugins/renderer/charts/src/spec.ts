import { record } from "@madarch/contract-ui";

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
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strings = (v: unknown): readonly string[] =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : [];
const numbers = (v: unknown): readonly number[] =>
  Array.isArray(v) ? v.map(num).filter((item): item is number => item !== undefined) : [];
function kindOf(v: unknown): ChartKind {
  return typeof v === "string" && KINDS.has(v) ? (v as ChartKind) : "heatmap";
}
function parseRows(v: unknown): readonly ChartRow[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((item) => {
    const row = record(item);
    const label = str(row?.label);
    const value = num(row?.value);
    return label !== undefined && value !== undefined ? [{ label, value }] : [];
  });
}
function parseNode(v: unknown): ChartNode | undefined {
  const node = record(v);
  const label = str(node?.label);
  if (!label) return undefined;
  const value = num(node?.value);
  const children = Array.isArray(node?.children)
    ? node.children.map(parseNode).filter((c): c is ChartNode => c !== undefined)
    : [];
  return {
    label,
    ...(value === undefined ? {} : { value }),
    ...(children.length === 0 ? {} : { children }),
  };
}
function parseNodes(v: unknown): readonly ChartNode[] {
  return Array.isArray(v) ? v.map(parseNode).filter((n): n is ChartNode => n !== undefined) : [];
}
function parseDays(v: unknown): readonly ChartDay[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((item) => {
    const day = record(item);
    const date = str(day?.date);
    const count = num(day?.count);
    return date !== undefined && count !== undefined ? [{ date, count }] : [];
  });
}
function parseMatrix(v: unknown): ChartMatrix | null {
  const m = record(v);
  if (!m) return null;
  const rows = strings(m.rows);
  const cols = strings(m.cols);
  if (rows.length === 0 || cols.length === 0) return null;
  const values = Array.isArray(m.values) ? m.values.map(numbers) : [];
  return { rows, cols, values };
}
function size(v: unknown): number | undefined {
  const n = num(v);
  return n !== undefined && n > 0 && n <= 2000 ? n : undefined;
}
export function parseSpec(source: string): ChartSpec {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    raw = {};
  }
  const obj = record(raw) ?? {};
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
