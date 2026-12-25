import type { ChartMatrix, ChartSpec } from "./spec.ts";
import { el, maxOf, round, svgRoot, textEl } from "./svg.ts";

const TOP = 24;
const PAD = 12;
function cellFill(value: number, max: number): string {
  if (value <= 0 || max <= 0) return "var(--surface-soft)";
  const level = Math.min(7, Math.max(1, Math.ceil((value / max) * 7)));
  return `var(--dg-c${String(level)})`;
}
function valueInk(value: number, max: number): string {
  if (max <= 0) return "var(--dg-ink)";
  return value / max >= 0.55 ? "var(--dg-surface)" : "var(--dg-ink)";
}
interface Grid {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly cellW: number;
  readonly cellH: number;
  readonly gap: number;
}
function gridOf(spec: ChartSpec, matrix: ChartMatrix, calendar: boolean): Grid {
  const left = calendar ? 48 : 96;
  const gap = calendar ? 2 : 4;
  const cellW = calendar ? 16 : 40;
  const cellH = calendar ? 16 : 24;
  const naturalW = left + matrix.cols.length * (cellW + gap) + PAD;
  const naturalH = TOP + matrix.rows.length * (cellH + gap) + PAD;
  const width = spec.width ?? Math.max(260, naturalW);
  const height = spec.height ?? Math.max(110, naturalH);
  const usableW = Math.max(40, width - left - PAD);
  const usableH = Math.max(40, height - TOP - PAD);
  return {
    width,
    height,
    left,
    gap,
    cellW: Math.max(4, usableW / matrix.cols.length - gap),
    cellH: Math.max(4, usableH / matrix.rows.length - gap),
  };
}
function drawCell(
  svg: SVGSVGElement,
  spec: ChartSpec,
  grid: Grid,
  row: number,
  col: number,
  value: number,
  max: number,
  calendar: boolean,
): void {
  const x = grid.left + col * (grid.cellW + grid.gap);
  const y = TOP + row * (grid.cellH + grid.gap);
  svg.append(
    el("rect", {
      x: round(x),
      y: round(y),
      width: round(grid.cellW),
      height: round(grid.cellH),
      rx: 2,
      fill: cellFill(value, max),
      "data-part": calendar ? "calendar-cell" : "mark",
      "data-i": row,
      "data-i2": col,
    }),
  );
  if (!spec.printValues || calendar || value <= 0) return;
  svg.append(
    textEl(round(x + grid.cellW / 2), round(y + grid.cellH / 2 + 4), String(value), {
      "text-anchor": "middle",
      "font-size": 10,
      fill: valueInk(value, max),
    }),
  );
}
function drawRow(
  svg: SVGSVGElement,
  spec: ChartSpec,
  matrix: ChartMatrix,
  grid: Grid,
  row: number,
  max: number,
  calendar: boolean,
): void {
  const y = TOP + row * (grid.cellH + grid.gap);
  const label = matrix.rows[row] ?? "";
  svg.append(
    textEl(grid.left - 8, y + grid.cellH / 2 + 4, label, {
      "text-anchor": "end",
      "font-size": calendar ? 10 : 11,
      fill: "var(--dg-muted)",
    }),
  );
  for (let col = 0; col < matrix.cols.length; col += 1) {
    drawCell(svg, spec, grid, row, col, matrix.values[row]?.[col] ?? 0, max, calendar);
  }
}
function drawHeadings(svg: SVGSVGElement, matrix: ChartMatrix, grid: Grid, calendar: boolean): void {
  matrix.cols.forEach((label, col) => {
    if (!label) return;
    const x = grid.left + col * (grid.cellW + grid.gap);
    svg.append(
      textEl(round(x + grid.cellW / 2), TOP - 8, label, {
        "text-anchor": "middle",
        "font-size": calendar ? 9 : 10,
        fill: "var(--dg-muted)",
      }),
    );
  });
}
export function drawHeatmap(spec: ChartSpec, matrix: ChartMatrix | null, calendar: boolean): SVGSVGElement {
  if (!matrix) return svgRoot(spec.width ?? 320, spec.height ?? 120, "magnitude", spec.title);
  const grid = gridOf(spec, matrix, calendar);
  const svg = svgRoot(grid.width, grid.height, "magnitude", spec.title);
  const max = maxOf(matrix.values);
  for (let row = 0; row < matrix.rows.length; row += 1) drawRow(svg, spec, matrix, grid, row, max, calendar);
  drawHeadings(svg, matrix, grid, calendar);
  return svg;
}
