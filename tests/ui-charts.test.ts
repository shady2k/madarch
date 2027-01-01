import type { GraphRow } from "../packages/contracts/graph/src/index.ts";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowserContribution } from "../plugins/interface/web/src/browser-contribution.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import ChartsComponent from "../plugins/ui/charts/src/browser.tsx";
import TableComponent from "../plugins/ui/table/src/browser.tsx";
import renderChart from "../plugins/renderer/charts/src/browser.ts";
import { drawChart } from "../plugins/renderer/charts/src/draw.ts";
import { parseSpec } from "../plugins/renderer/charts/src/spec.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CHARTS: BrowserContribution = {
  slot: "component",
  componentId: "ui.charts",
  url: "/ui/charts.js",
  version: "1.0.0",
  framework: "react",
  render: ChartsComponent,
};
const TABLE: BrowserContribution = {
  slot: "component",
  componentId: "ui.table",
  url: "/ui/table.js",
  version: "1.0.0",
  framework: "react",
  render: TableComponent,
};
const RENDERER: BrowserContribution = {
  slot: "renderer",
  declaration: { slot: "renderer", version: "1.0.0", url: "/ui/chart.js", formats: ["chart"] },
  handler: { render: renderChart },
};
const text = (el: Element): string => el.textContent;
const spec = (value: GraphRow) => parseSpec(JSON.stringify(value));

async function renderChartNode(props: GraphRow, withRenderer = false): Promise<HTMLElement> {
  const slots = loadSlots(withRenderer ? [CHARTS, TABLE, RENDERER] : [CHARTS, TABLE]);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "ui.charts", instanceId: "chart-1", props },
      [],
      () => Promise.resolve({}),
      new AbortController().signal,
    );
  });
  assert.ok(el);
  return el;
}

void test("charts renderer plugin draws accessible SVG marks for every chart kind", () => {
  const heat = drawChart(
    spec({
      kind: "heatmap",
      title: "Load",
      matrix: {
        rows: ["Mon", "Tue"],
        cols: ["W1", "W2"],
        values: [
          [1, 4],
          [2, 0],
        ],
      },
      printValues: true,
    }),
  );
  assert.equal(heat.getAttribute("role"), "img");
  assert.equal(heat.getAttribute("aria-label"), "Load");
  assert.ok(heat.hasAttribute("data-dg-magnitude"));
  assert.equal(heat.querySelectorAll("[data-part='mark']").length, 4);
  assert.match(text(heat), /4/);
  const calendar = drawChart(
    spec({ kind: "activity", title: "Cal", matrix: { rows: ["Mon"], cols: ["W1"], values: [[3]] } }),
  );
  assert.equal(calendar.querySelectorAll("[data-part='calendar-cell']").length, 1);
  const spark = drawChart(spec({ kind: "sparkline", title: "Trend", values: [1, 4, 2] }));
  assert.ok(spark.querySelector("[data-part='sparkline']"));
  assert.equal(spark.getAttribute("data-chart-palette"), "categorical");
});

void test("charts renderer plugin draws treemap and sunburst marks and wraps rendered output", () => {
  const tree = drawChart(
    spec({
      kind: "treemap",
      title: "Sizes",
      nodes: [
        { label: "A", value: 3 },
        { label: "B", value: 1 },
      ],
    }),
  );
  assert.equal(tree.querySelectorAll("[data-part='mark']").length, 2);
  const sun = drawChart(
    spec({ kind: "sunburst", title: "Tree", nodes: [{ label: "Root", children: [{ label: "A", value: 2 }] }] }),
  );
  assert.ok(sun.querySelectorAll("[data-part='mark']").length >= 2);
  assert.equal(parseSpec("not json").kind, "heatmap");
  const wrapped = renderChart("chart", JSON.stringify({ kind: "sparkline", title: "T", values: [1, 2] }), () =>
    document.createElement("pre"),
  );
  assert.equal(wrapped.dataset.part, "chart-render");
  assert.ok(wrapped.querySelector("svg"));
});

void test("charts renderer plugin lays out nested treemap children with positive boxes", () => {
  const nested = drawChart(
    spec({
      kind: "treemap",
      title: "Nested",
      nodes: [
        {
          label: "A",
          children: [
            { label: "A1", value: 2 },
            { label: "A2", value: 1 },
          ],
        },
      ],
    }),
  );
  const boxes = [...nested.querySelectorAll("[data-part='mark']")];
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((box) => Number(box.getAttribute("width")) > 0 && Number(box.getAttribute("height")) > 0));
});

void test("ui.charts renders accessible DOM fallbacks when no chart renderer is registered", async () => {
  const activity = await renderChartNode({
    kind: "activity",
    title: "Activity",
    days: [
      { date: "2026-01-05", count: 2 },
      { date: "2026-01-06", count: 1 },
    ],
  });
  assert.equal(activity.querySelector("[data-testid='activity-calendar']")?.getAttribute("role"), "img");
  assert.match(text(activity), /3 events over 2 days/);
  assert.match(text(activity), /Less/);
  assert.match(text(activity), /More/);
  const heat = await renderChartNode({
    kind: "heatmap",
    title: "Load",
    matrix: {
      rows: ["A", "B"],
      cols: ["X", "Y"],
      values: [
        [1, 2],
        [3, 4],
      ],
    },
  });
  assert.match(text(heat), /1, 2/);
  const spark = await renderChartNode({ kind: "sparkline", title: "Trend", values: [2, 5, 3] });
  assert.ok(spark.querySelector("[data-part='chart-fallback']"));
  assert.match(text(spark), /2, 5, 3/);
  const treemap = await renderChartNode({
    kind: "treemap",
    title: "Tree",
    nodes: [{ label: "Known", value: 2 }, { label: "Unknown" }],
  });
  assert.ok(treemap.querySelector("[data-testid='chart-missing']"));
  assert.match(text(treemap), /Unknown/);
  const empty = await renderChartNode({ kind: "calendar", title: "Cal", days: [] });
  assert.ok(empty.querySelector("[data-testid='chart-empty']"));
});

void test("ui.charts delegates SVG figures to the registered chart renderer and keeps table facts", async () => {
  const heat = await renderChartNode(
    { kind: "heatmap", title: "Load", matrix: { rows: ["A"], cols: ["X", "Y"], values: [[1, 2]] } },
    true,
  );
  assert.ok(heat.querySelector("[data-part='chart-figure'] svg[data-dg-magnitude] [data-part='mark']"));
  const activity = await renderChartNode(
    {
      kind: "activity",
      title: "Activity",
      from: "2026-01-05",
      to: "2026-01-11",
      days: [
        { date: "2026-01-05", count: 2 },
        { date: "2026-01-06", count: 1 },
      ],
    },
    true,
  );
  assert.ok(activity.querySelector("svg [data-part='calendar-cell']"));
  const spark = await renderChartNode({ kind: "sparkline", title: "Trend", values: [1, 4, 2] }, true);
  assert.ok(spark.querySelector("svg [data-part='sparkline']"));
  const sun = await renderChartNode(
    { kind: "sunburst", title: "Tree", nodes: [{ label: "Root", children: [{ label: "A", value: 2 }] }] },
    true,
  );
  assert.ok(sun.querySelector("svg [data-part='mark']"));
  const fact = await renderChartNode(
    {
      kind: "fact",
      title: "Facts",
      display: "bar",
      rows: [{ label: "Open", value: 2, href: "#open" }],
    },
    true,
  );
  assert.ok(fact.querySelector("table.ui-table"));
  assert.match(text(fact), /Open/);
  assert.equal(fact.querySelector("[data-display='bar']")?.getAttribute("data-display"), "bar");
});
