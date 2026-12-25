import type { ChartSpec } from "./spec.ts";
import { drawHeatmap } from "./heatmap.ts";
import { drawSparkline } from "./sparkline.ts";
import { drawSunburst } from "./sunburst.ts";
import { drawTreemap } from "./treemap.ts";

export function drawChart(spec: ChartSpec): SVGSVGElement {
  if (spec.kind === "heatmap") return drawHeatmap(spec, spec.matrix, false);
  if (spec.kind === "calendar" || spec.kind === "activity") return drawHeatmap(spec, spec.matrix, true);
  if (spec.kind === "sparkline") return drawSparkline(spec);
  if (spec.kind === "sunburst") return drawSunburst(spec);
  return drawTreemap(spec);
}
