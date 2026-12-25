import { hierarchy, partition, type HierarchyRectangularNode } from "d3-hierarchy";
import { arc } from "d3-shape";
import type { ChartNode, ChartSpec } from "./spec.ts";
import { el, round, svgRoot, textEl } from "./svg.ts";

const TAU = Math.PI * 2;
type SliceNode = HierarchyRectangularNode<ChartNode>;
interface SliceDatum {
  readonly x0: number;
  readonly x1: number;
  readonly depth: number;
}
interface Geometry {
  readonly size: number;
  readonly inner: number;
  readonly ring: number;
}

function layoutSunburst(nodes: readonly ChartNode[]): readonly SliceNode[] {
  const root = hierarchy<ChartNode>({ label: "", children: nodes }, (datum) => datum.children)
    .sum((datum) => datum.value ?? 0)
    .sort((left, right) => (right.value ?? 0) - (left.value ?? 0));
  return partition<ChartNode>().size([TAU, 1])(root).descendants();
}

function ringOf(geometry: Geometry, depth: number): number {
  return geometry.inner + (depth - 1) * geometry.ring;
}

function arcGenerator(geometry: Geometry) {
  return arc<SliceDatum>()
    .startAngle((datum) => datum.x0)
    .endAngle((datum) => datum.x1)
    .padAngle((datum) => Math.min(0.015, (datum.x1 - datum.x0) / 12))
    .padRadius(geometry.inner)
    .innerRadius((datum) => ringOf(geometry, datum.depth))
    .outerRadius((datum) => ringOf(geometry, datum.depth + 1));
}

function drawSlice(
  svg: SVGSVGElement,
  node: SliceNode,
  gen: ReturnType<typeof arcGenerator>,
  geometry: Geometry,
  index: number,
): void {
  const span = node.x1 - node.x0;
  if (span <= 0 || (node.value ?? 0) <= 0) return;
  const pathData = gen(node);
  if (!pathData) return;
  const path = el("path", {
    d: pathData,
    fill: `var(--dg-c${String((index % 7) + 1)})`,
    stroke: "var(--dg-surface)",
    "stroke-width": 1,
    "data-part": "mark",
  });
  const title = el("title");
  title.textContent = `${node.data.label}: ${String(round(node.value ?? 0))}`;
  path.append(title);
  svg.append(path);
  if (span < 0.35 || geometry.ring < 18) return;
  const [cx, cy] = gen.centroid(node);
  svg.append(
    textEl(round(geometry.size / 2 + cx), round(geometry.size / 2 + cy + 3), node.data.label.slice(0, 8), {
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
  if (spec.nodes.length === 0) return svg;
  const outer = size / 2 - 4;
  const inner = outer * 0.28;
  const geometry = { size, inner, ring: (outer - inner) / spec.depth };
  const gen = arcGenerator(geometry);
  const nodes = layoutSunburst(spec.nodes).filter(
    (node) => node.depth > 0 && node.depth <= spec.depth && (node.value ?? 0) > 0,
  );
  nodes.forEach((node, index) => {
    drawSlice(svg, node, gen, geometry, index);
  });
  return svg;
}
