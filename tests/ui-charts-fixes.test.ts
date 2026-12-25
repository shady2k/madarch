import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrowserContribution } from "../plugins/interface/web/src/browser-contribution.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import ChartsComponent from "../plugins/ui/charts/src/browser.tsx";
import TableComponent from "../plugins/ui/table/src/browser.tsx";
import ButtonComponent from "../plugins/ui/button/src/browser.tsx";
import renderChart from "../plugins/renderer/charts/src/browser.ts";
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
const BUTTON: BrowserContribution = {
  slot: "component",
  componentId: "ui.button",
  url: "/ui/button.js",
  version: "1.0.0",
  framework: "react",
  render: ButtonComponent,
};
const RENDERER: BrowserContribution = {
  slot: "renderer",
  declaration: { slot: "renderer", version: "1.0.0", url: "/ui/chart.js", formats: ["chart"] },
  handler: { render: renderChart },
};
const text = (el: Element): string => el.textContent;
const FAR_DAYS = [
  { date: "1900-01-01", count: 1 },
  { date: "2026-01-01", count: 1 },
];

async function renderChartNode(props: Readonly<Record<string, unknown>>): Promise<HTMLElement> {
  const slots = loadSlots([CHARTS, TABLE, BUTTON, RENDERER]);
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

void test("ui.charts calendar keeps far-apart summaries grid-free and bounds explicit windows", async () => {
  const far = await renderChartNode({ kind: "activity", title: "Activity", days: FAR_DAYS });
  assert.equal(far.querySelector("svg"), null);
  assert.match(text(far), /2 events over 2 days/);
  const windowed = await renderChartNode({
    kind: "calendar",
    title: "Cal",
    from: "2026-01-05",
    to: "2026-01-11",
    days: [{ date: "2026-01-06", count: 2 }],
  });
  assert.equal(windowed.querySelectorAll("svg [data-part='calendar-cell']").length, 7);
  const tooWide = await renderChartNode({
    kind: "calendar",
    title: "Wide",
    from: "1900-01-01",
    to: "2026-01-01",
    days: [{ date: "2026-01-01", count: 1 }],
  });
  assert.equal(tooWide.querySelector("svg"), null);
});

void test("ui.charts Fact Chart keeps each href on its own source row", async () => {
  const fact = await renderChartNode({
    kind: "fact",
    title: "Facts",
    display: "bar",
    rows: [
      { label: "Skipped", href: "#a" },
      { label: "Kept", value: 2, href: "#b" },
    ],
  });
  assert.equal(fact.querySelector("a[href='#a']"), null);
  assert.ok(fact.querySelector("a[href='#b']"));
  assert.match(text(fact), /Kept/);
});
