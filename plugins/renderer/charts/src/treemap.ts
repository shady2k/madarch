import { hierarchy, treemap, treemapSquarify, type HierarchyRectangularNode } from "d3-hierarchy";
import type { ChartNode, ChartSpec } from "./spec.ts";
import { el, round, svgRoot, textEl, truncate } from "./svg.ts";

type BoxNode = HierarchyRectangularNode<ChartNode>;

function layoutTreemap(nodes: readonly ChartNode[], width: number, height: number): readonly BoxNode[] {
  const root = hierarchy<ChartNode>({ label: "", children: nodes }, (datum) => datum.children)
    .sum((datum) => datum.value ?? 0)
    .sort((left, right) => (right.value ?? 0) - (left.value ?? 0));
  const laid = treemap<ChartNode>()
    .size([width, height])
    .paddingInner(2)
    .paddingOuter(0)
    .round(true)
    .tile(treemapSquarify)(root);
  return laid.descendants().filter((node) => node.depth > 0 && (node.value ?? 0) > 0);
}

function drawBox(svg: SVGSVGElement, box: BoxNode, index: number): void {
  const width = box.x1 - box.x0;
  const height = box.y1 - box.y0;
  if (width <= 0 || height <= 0) return;
  const rect = el("rect", {
    x: round(box.x0),
    y: round(box.y0),
    width: round(width),
    height: round(height),
    rx: 2,
    fill: `var(--dg-c${String((index % 7) + 1)})`,
    stroke: "var(--dg-surface)",
    "stroke-width": 1,
    "data-part": "mark",
  });
  const title = el("title");
  title.textContent = `${box.data.label}: ${String(round(box.value ?? 0))}`;
  rect.append(title);
  svg.append(rect);
  if (width < 44 || height < 18) return;
  svg.append(
    textEl(round(box.x0 + 4), round(box.y0 + 14), truncate(box.data.label, width - 8), {
      "font-size": 10,
      fill: "var(--dg-surface)",
    }),
  );
}

export function drawTreemap(spec: ChartSpec): SVGSVGElement {
  const width = spec.width ?? 520;
  const height = spec.height ?? 220;
  const svg = svgRoot(width, height, "categorical", spec.title);
  if (spec.nodes.length === 0) return svg;
  layoutTreemap(spec.nodes, width, height).forEach((box, index) => {
    drawBox(svg, box, index);
  });
  return svg;
}
