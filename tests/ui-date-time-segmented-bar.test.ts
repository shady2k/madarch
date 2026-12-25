import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  UiDateTimeFieldProps,
  UiDateTimePanelProps,
  UiSegmentedBarProps,
} from "../packages/contracts/ui/src/index.ts";
import DateTimeFieldPlugin from "../plugins/ui/date-time-field/src/browser.tsx";
import DateTimePanelPlugin from "../plugins/ui/date-time-panel/src/browser.tsx";
import SegmentedBarPlugin from "../plugins/ui/segmented-bar/src/browser.tsx";
import { render, SharedReact } from "./ui-form-primitives-harness.ts";

void test("ui.date-time-panel navigates months and commits the selected ISO value", async () => {
  const committed: string[] = [];
  const cleared: boolean[] = [];
  const view = await render(DateTimePanelPlugin, {
    value: "2026-12-25T15:45:30",
    locale: "en",
    labels: { title: "Pick date", clear: "Clear", done: "Apply" },
    testId: "panel-test",
    onCommit: (next: string) => committed.push(next),
    onClear: () => cleared.push(true),
  } satisfies UiDateTimePanelProps);
  try {
    const panel = document.querySelector<HTMLElement>("[data-testid=panel-test]");
    assert.ok(panel);
    const month = panel.querySelector("[data-testid=date-time-month]")?.textContent ?? "";
    assert.match(month, /2026/);
    await view.click(panel.querySelector("[data-testid=date-time-next]"));
    assert.notEqual(panel.querySelector("[data-testid=date-time-month]")?.textContent, month);
    await view.click(panel.querySelector("[data-testid=date-time-previous]"));
    await view.click(panel.querySelector("[data-testid=date-time-done]"));
    assert.equal(committed.length, 1);
    assert.equal(new Date(committed[0] ?? "").getTime(), new Date("2026-12-25T15:45:30").getTime());
    await view.click(panel.querySelector("[data-testid=date-time-clear]"));
    assert.deepEqual(cleared, [true]);
  } finally {
    await view.cleanup();
  }
});

void test("ui.date-time-field opens its dialog panel and propagates committed value", async () => {
  const changed: string[] = [];
  const view = await render(DateTimeFieldPlugin, {
    label: "Scheduled at",
    value: "2026-12-25T15:45:30",
    locale: "en",
    testId: "dt-field",
    onChange: (next: string) => changed.push(next),
  } satisfies UiDateTimeFieldProps);
  try {
    const trigger = view.host.querySelector<HTMLButtonElement>("[data-testid=dt-field]");
    assert.ok(trigger);
    assert.match(trigger.getAttribute("aria-label") ?? "", /^Scheduled at:/);
    await view.click(trigger);
    const dialog = document.querySelector("[role=dialog]");
    assert.ok(dialog);
    assert.match(dialog.textContent, /Scheduled at/);
    await view.click(dialog.querySelector("[data-testid=date-time-done]"));
    assert.equal(changed.length, 1);
    assert.equal(new Date(changed[0] ?? "").getTime(), new Date("2026-12-25T15:45:30").getTime());
  } finally {
    await view.cleanup();
  }
});

void test("ui.segmented-bar draws positive strips, zero legend rows, hover dimming and empty state", async () => {
  const view = await render(SegmentedBarPlugin, {
    label: "Storage",
    total: "10 GB",
    totalTitle: "Total used",
    badges: ["live"],
    summaryLabel: "Storage distribution",
    segments: [
      { key: "a", label: "Alpha", value: 6, formattedValue: "6 GB", exactValue: "6.00 GB", paletteIndex: 1 },
      { key: "b", label: "Beta", value: 4, formattedValue: "4 GB", exactValue: "4.00 GB", paletteIndex: 2 },
      { key: "c", label: "Zero", value: 0, formattedValue: "0 GB", exactValue: "0.00 GB", paletteIndex: 3 },
    ],
    testId: "bar-test",
  } satisfies UiSegmentedBarProps);
  try {
    const bar = view.host.querySelector<HTMLElement>("[data-testid=bar-test]");
    assert.ok(bar);
    assert.equal(bar.getAttribute("data-state"), "filled");
    assert.equal(bar.querySelectorAll("[data-part=strip]").length, 2);
    assert.equal(bar.querySelectorAll("[data-part=legend-item]").length, 3);
    assert.equal(bar.querySelector("[data-segment=c]")?.getAttribute("data-zero"), "true");
    const track = bar.querySelector("[data-part=track]");
    assert.equal(track?.getAttribute("role"), "img");
    await SharedReact.act(async () => {
      bar.querySelector("[data-segment=b]")?.dispatchEvent(new Event("pointerover", { bubbles: true }));
      await Promise.resolve();
    });
    assert.equal(bar.querySelector("[data-segment=a]")?.getAttribute("data-dimmed"), "true");
  } finally {
    await view.cleanup();
  }
});

void test("ui.segmented-bar renders unknown state when emptyText is set", async () => {
  const empty = await render(SegmentedBarPlugin, {
    label: "Storage",
    total: "—",
    summaryLabel: "Storage distribution",
    segments: [],
    emptyText: "No usage yet",
    testId: "bar-empty",
  } satisfies UiSegmentedBarProps);
  try {
    const node = empty.host.querySelector<HTMLElement>("[data-testid=bar-empty]");
    assert.equal(node?.getAttribute("data-state"), "unknown");
    const emptyLabel = node.querySelector(".ui-segmented-bar-empty");
    assert.ok(emptyLabel);
    assert.match(emptyLabel.textContent, /No usage yet/);
  } finally {
    await empty.cleanup();
  }
});
