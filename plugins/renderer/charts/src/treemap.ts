import type { ChartNode, ChartSpec } from "./spec.ts";
import { el, round, svgRoot, textEl, truncate } from "./svg.ts";

interface Box {
  readonly node: ChartNode;
  readonly value: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
function weight(node: ChartNode): number {
  if (typeof node.value === "number" && node.value > 0) return node.value;
  return (node.children ?? []).reduce((sum, child) => sum + weight(child), 0);
}
interface Entry {
  readonly node: ChartNode;
  readonly value: number;
}
function split(entries: readonly Entry[]): readonly [readonly Entry[], readonly Entry[]] {
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  const left: Entry[] = [];
  const right: Entry[] = [];
  let acc = 0;
  for (const entry of entries) {
    if (left.length === 0 || acc + entry.value <= total / 2) {
      left.push(entry);
      acc += entry.value;
    } else right.push(entry);
  }
  return right.length === 0 ? [left.slice(0, -1), left.slice(-1)] : [left, right];
}
function layout(entries: readonly Entry[], x: number, y: number, w: number, h: number): readonly Box[] {
  if (entries.length === 0) return [];
  if (entries.length === 1) {
    const item = entries[0];
    return item ? [{ node: item.node, value: item.value, x, y, w, h }] : [];
  }
  const [left, right] = split(entries);
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  const leftSum = left.reduce((sum, entry) => sum + entry.value, 0);
  const ratio = total > 0 ? leftSum / total : 0.5;
  if (w >= h) {
    const cut = w * ratio;
    return [...layout(left, x, y, cut, h), ...layout(right, x + cut, y, w - cut, h)];
  }
  const cut = h * ratio;
  return [...layout(left, x, y, w, cut), ...layout(right, x, y + cut, w, h - cut)];
}
function drawBox(svg: SVGSVGElement, box: Box, index: number): void {
  const fill = `var(--dg-c${String((index % 7) + 1)})`;
  const rect = el("rect", {
    x: round(box.x),
    y: round(box.y),
    width: round(Math.max(1, box.w)),
    height: round(Math.max(1, box.h)),
    rx: 2,
    fill,
    stroke: "var(--dg-surface)",
    "stroke-width": 1,
    "data-part": "mark",
  });
  const title = el("title");
  title.textContent = `${box.node.label}: ${String(round(box.value))}`;
  rect.append(title);
  svg.append(rect);
  if (box.w < 44 || box.h < 18) return;
  svg.append(
    textEl(round(box.x + 4), round(box.y + 14), truncate(box.node.label, box.w - 8), {
      "font-size": 10,
      fill: "var(--dg-surface)",
    }),
  );
}
export function drawTreemap(spec: ChartSpec): SVGSVGElement {
  const width = spec.width ?? 520;
  const height = spec.height ?? 220;
  const svg = svgRoot(width, height, "categorical", spec.title);
  const entries = spec.nodes.map((node) => ({ node, value: weight(node) })).filter((entry) => entry.value > 0);
  if (entries.length === 0) return svg;
  const boxes = layout(entries, 0, 0, width, height);
  boxes.forEach((box, index) => {
    drawBox(svg, box, index);
  });
  return svg;
}
