import type { ChartSpec } from "./spec.ts";
import { el, round, svgRoot } from "./svg.ts";

const PAD = 6;
function points(values: readonly number[], width: number, height: number): readonly (readonly [number, number])[] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const innerW = Math.max(1, width - PAD * 2);
  const innerH = Math.max(1, height - PAD * 2);
  return values.map((value, index) => {
    const x = PAD + (values.length === 1 ? innerW / 2 : (index / (values.length - 1)) * innerW);
    const y = PAD + (1 - (value - min) / span) * innerH;
    return [round(x), round(y)] as const;
  });
}
function pathOf(pts: readonly (readonly [number, number])[]): string {
  return pts.map(([x, y], i) => `${i === 0 ? "M" : "L"}${String(x)} ${String(y)}`).join(" ");
}
export function drawSparkline(spec: ChartSpec): SVGSVGElement {
  const width = spec.width ?? 480;
  const height = spec.height ?? 60;
  const svg = svgRoot(width, height, "categorical", spec.title);
  if (spec.values.length === 0) return svg;
  const pts = points(spec.values, width, height);
  const line = pathOf(pts);
  if (pts.length > 1) {
    const first = pts[0] ?? [PAD, height - PAD];
    const last = pts[pts.length - 1] ?? [width - PAD, height - PAD];
    const area = `${line} L${String(last[0])} ${String(height - PAD)} L${String(first[0])} ${String(height - PAD)} Z`;
    svg.append(el("path", { d: area, fill: "var(--dg-c7)", opacity: 0.35 }));
  }
  svg.append(
    el("path", {
      d: line,
      fill: "none",
      stroke: "var(--dg-c1)",
      "stroke-width": 1.5,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "data-part": "sparkline",
    }),
  );
  const last = pts[pts.length - 1];
  if (last) svg.append(el("circle", { cx: last[0], cy: last[1], r: 2, fill: "var(--dg-c1)" }));
  return svg;
}
