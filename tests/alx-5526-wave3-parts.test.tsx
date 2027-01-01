import { captureFixtureUi } from "../test-support/ui-fixture-component.ts";
import "./dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { UiModule } from "../packages/contracts/ui/src/index.ts";
import ProgressSummary from "../plugins/ui/progress-summary/src/browser.tsx";
import ProgressBreakdown from "../plugins/ui/progress-breakdown/src/browser.tsx";
import RecordInspector from "../plugins/ui/record-inspector/src/browser.tsx";
import DetailInspector from "../plugins/ui/detail-inspector/src/browser.tsx";
import { createProgressSummary } from "../plugins/ui/progress-summary/src/index.ts";
import { createProgressBreakdown } from "../plugins/ui/progress-breakdown/src/index.ts";
import { createStageItem } from "../plugins/ui/stage-item/src/index.ts";
import { createStageList } from "../plugins/ui/stage-list/src/index.ts";
import { createWorkView } from "../plugins/ui/work-view/src/index.ts";
import { createWorkCollection } from "../plugins/ui/work-collection/src/index.ts";
import { createEventFeed } from "../plugins/ui/event-feed/src/index.ts";
import { createRecordInspector } from "../plugins/ui/record-inspector/src/index.ts";
import { createDetailInspector } from "../plugins/ui/detail-inspector/src/index.ts";
import { createWorkspaceSettings } from "../plugins/ui/workspace-settings/src/index.ts";
import { createAutomationWorkspace } from "../plugins/ui/automation-workspace/src/index.ts";
import { h, renderUI } from "./alx-5526-wave3-harness.tsx";

void test("Wave 3 plugins register component slots", () => {
  const cases = [
    [createProgressSummary, "ui.progress-summary"],
    [createProgressBreakdown, "ui.progress-breakdown"],
    [createStageItem, "ui.stage-item"],
    [createStageList, "ui.stage-list"],
    [createWorkView, "ui.work-view"],
    [createWorkCollection, "ui.work-collection"],
    [createEventFeed, "ui.event-feed"],
    [createRecordInspector, "ui.record-inspector"],
    [createDetailInspector, "ui.detail-inspector"],
    [createWorkspaceSettings, "ui.workspace-settings"],
    [createAutomationWorkspace, "ui.automation-workspace"],
  ] as const;
  for (const [create, id] of cases) {
    const found: UiModule[] = [];
    const plugin = create();
    const token = plugin.manifest.provides[0];
    assert.ok(token);
    found.push(...captureFixtureUi(plugin, token.name));
    const mod = found.at(0);
    assert.ok(mod);
    assert.equal(mod.slot, "component");
    assert.equal(mod.componentId, id);
    assert.ok("entry" in mod && mod.entry.endsWith("/browser.tsx"));
  }
});

void test("progress summary and breakdown render sections, charts and links", () => {
  const props = {
    title: "Plan",
    description: "Track it",
    status: "active",
    value: "42%",
    progress: { value: 2, max: 4, label: "Steps" },
    metrics: [{ id: "m1", label: "Done", value: 2, hint: "tasks" }],
    actions: h("span", null, "Act"),
    children: h("p", null, "Extra"),
  };
  const summary = renderUI(ProgressSummary, props);
  assert.match(summary.html, /data-title="Plan" data-description="Track it"/);
  assert.match(summary.html, /data-badge="outline">active/);
  assert.match(
    summary.html,
    /data-chart="progress" data-max="4" data-rows="\[{&quot;label&quot;:&quot;Steps&quot;,&quot;value&quot;:2}\]"/,
  );
  assert.match(summary.html, /Steps · 2 \/ 4/);
  assert.match(summary.html, /data-card="tile" data-title="Done" data-description="2 · tasks"/);
  assert.match(summary.html, /<p>Extra<\/p>/);
  const links = [
    { id: "l1", label: "Runs", href: "#runs" },
    { id: "l2", label: "Pick" },
  ];
  const breakdown = renderUI(ProgressBreakdown, {
    title: "Counters",
    totalLabel: "Total 4",
    segments: [{ id: "s1", label: "Open", value: 3, hint: "items" }],
    links,
  });
  assert.match(breakdown.html, /data-title="Counters" data-description="Total 4"/);
  assert.match(breakdown.html, /data-title="Open" data-description="3 · items"/);
  assert.match(breakdown.html, /href="#runs"/);
  assert.equal(breakdown.calls["ui.button"]?.length, 2);
});

void test("record inspector composes facts, progress, source and children", () => {
  const record = renderUI(RecordInspector, {
    title: "Run 7",
    subtitle: "Manual",
    badge: "done",
    facts: [{ id: "f1", label: "Source", value: "manual" }],
    progress: { value: 1, max: 3 },
    source: "Report",
    children: h("p", null, "After"),
  });
  assert.match(record.html, /data-title="Run 7" data-description="Manual"/);
  assert.match(record.html, /data-dl="compact"/);
  assert.match(record.html, /<dt>Source<\/dt><dd>manual<\/dd>/);
  assert.match(record.html, /data-progress-summary="Progress"/);
  assert.match(record.html, /data-card="reading"[^>]*>Report<\/article>/);
  assert.match(record.html, /<p>After<\/p>/);
});

void test("detail inspector renders labels, descriptions, values and form slot", () => {
  const detail = renderUI(DetailInspector, {
    title: "Edit object",
    form: h("form", { "data-form": "edit" }, h("p", null, "Field")),
    items: [
      { id: "a", label: "General", description: "Basics", value: "Value" },
      { id: "b", label: "Open", href: "#type", active: true },
      { id: "c", label: "Choose", onSelect: () => {} },
    ],
  });
  assert.match(detail.html, /data-title="Edit object"/);
  assert.match(detail.html, /data-detail-item="a"/);
  assert.match(detail.html, /Basics/);
  assert.match(detail.html, /<dt>General<\/dt><dd>Value<\/dd>/);
  assert.match(detail.html, /href="#type"/);
  assert.match(detail.html, /data-variant="default"[^>]*>Open/);
  assert.match(detail.html, /<button type="button" data-variant="outline"[^>]*>Choose/);
  assert.match(detail.html, /data-form="edit"/);
});

void test("detail inspector omits its header inside a sheet", () => {
  const sheet = renderUI(DetailInspector, {
    items: [],
    form: h("form", { "data-form": "sheet" }, h("p", null, "Field")),
  });
  assert.doesNotMatch(sheet.html, /data-variant/);
  assert.match(sheet.html, /data-form="sheet"/);
});
