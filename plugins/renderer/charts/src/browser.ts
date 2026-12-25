import type { UiSlots } from "@madarch/contract-ui";
import { drawChart } from "./draw.ts";
import { parseSpec } from "./spec.ts";

const chart: UiSlots["renderer"] = (_format, source) => {
  const wrapper = document.createElement("div");
  wrapper.dataset.part = "chart-render";
  wrapper.append(drawChart(parseSpec(source)));
  return wrapper;
};

export default chart;
