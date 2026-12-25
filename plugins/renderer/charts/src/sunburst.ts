import type { ChartNode, ChartSpec } from "./spec.ts";
import { el, round, svgRoot, textEl } from "./svg.ts";

const TAU = Math.PI * 2;
interface Slice {
  readonly node: ChartNode;
  readonly start: number;
  readonly end: number;
  readonly level: number;
  readonly color: number;
}
function weight(node: ChartNode): number {
  if (typeof node.value === "number" && node.value > 0) return node.value;
  return (node.children ?? []).reduce((sum, child) => sum + weight(child), 0);
}
function collect(
  nodes: readonly ChartNode[],
  start: number,
  end: number,
  level: number,
  depth: number,
  colorBase: number,
  out: Slice[],
): void {
  const total = nodes.reduce((sum, node) => sum + weight(node), 0);
  if (total <= 0) return;
  let cursor = start;
  nodes.forEach((node, index) => {
    const span = (end - start) * (weight(node) / total);
    const next = cursor + span;
    const color = ((colorBase + index) % 7) + 1;
    if (span > 0) out.push({ node, start: cursor, end: next, level, color });
    if (level < depth && node.children?.length)
      collect(node.children, cursor, next, level + 1, depth, colorBase + index + 1, out);
    cursor = next;
  });
}
function polar(cx: number, cy: number, radius: number, angle: number): readonly [number, number] {
  return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
}
function arcPath(cx: number, cy: number, inner: number, outer: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, outer, a0);
  const [x1, y1] = polar(cx, cy, outer, a1);
  const [x2, y2] = polar(cx, cy, inner, a1);
  const [x3, y3] = polar(cx, cy, inner, a0);
  const n = (value: number): string => String(round(value));
  return [
    `M${n(x0)} ${n(y0)}`,
    `A${n(outer)} ${n(outer)} 0 ${String(large)} 1 ${n(x1)} ${n(y1)}`,
    `L${n(x2)} ${n(y2)}`,
    `A${n(inner)} ${n(inner)} 0 ${String(large)} 0 ${n(x3)} ${n(y3)}`,
    "Z",
  ].join(" ");
}
function drawSlice(svg: SVGSVGElement, slice: Slice, size: number, depth: number): void {
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size / 2 - 4;
  const innerR = outerR * 0.28;
  const ring = (outerR - innerR) / depth;
  const inner = innerR + (slice.level - 1) * ring;
  const outer = inner + ring;
  const gap = Math.min(0.015, (slice.end - slice.start) / 12);
  const a0 = slice.start - Math.PI / 2 + gap;
  const a1 = slice.end - Math.PI / 2 - gap;
  if (a1 <= a0) return;
  const path = el("path", {
    d: arcPath(cx, cy, inner, outer, a0, a1),
    fill: `var(--dg-c${String(slice.color)})`,
    stroke: "var(--dg-surface)",
    "stroke-width": 1,
    "data-part": "mark",
  });
  const title = el("title");
  title.textContent = `${slice.node.label}: ${String(round(weight(slice.node)))}`;
  path.append(title);
  svg.append(path);
  if (a1 - a0 < 0.35 || ring < 18) return;
  const mid = (a0 + a1) / 2;
  const [x, y] = polar(cx, cy, (inner + outer) / 2, mid);
  svg.append(
    textEl(round(x), round(y + 3), slice.node.label.slice(0, 8), {
      "text-anchor": "middle",
      "font-size": 9,
      fill: "var(--dg-surface)",
    }),
  );
}
export function drawSunburst(spec: ChartSpec): SVGSVGElement {
  const width = spec.width ?? 260;
  const size = Math.min(width, spec.height ?? width);
  const svg = svgRoot(size, size, "categorical", spec.title);
  const slices: Slice[] = [];
  collect(spec.nodes, 0, TAU, 1, spec.depth, 0, slices);
  for (const slice of slices) drawSlice(svg, slice, size, spec.depth);
  return svg;
}
