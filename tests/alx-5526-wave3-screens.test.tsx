import { staticCollection } from "../packages/contracts/ui/src/index.ts";
import "./dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ReactNode } from "react";
import type { UiCollectionViewProps, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import StageItem from "../plugins/ui/stage-item/src/browser.tsx";
import StageList from "../plugins/ui/stage-list/src/browser.tsx";
import WorkView from "../plugins/ui/work-view/src/browser.tsx";
import WorkCollection from "../plugins/ui/work-collection/src/browser.tsx";
import EventFeed from "../plugins/ui/event-feed/src/browser.tsx";
import WorkspaceSettings from "../plugins/ui/workspace-settings/src/browser.tsx";
import AutomationWorkspace from "../plugins/ui/automation-workspace/src/browser.tsx";
import { TitleActions, type ObjectEditActions } from "../plugins/page/object/src/edit-actions.tsx";
import { h, renderUI } from "./alx-5526-wave3-harness.tsx";

const empty = staticCollection({ entityKind: "task", id: "fixture" }, [], [], "title");
const collection: UiCollectionViewProps = { ...empty, data: { ...empty.data, total: 2 } };

void test("work view and work collection compose header, stages and collection", () => {
  const work = renderUI(WorkView, {
    title: "Milestone",
    description: "Work",
    summary: h("p", null, "Summary"),
    collectionTitle: "Tasks",
    stages: [
      { id: "", label: "All" },
      { id: "s1", label: "Doing" },
    ],
    stageLabel: "Stages",
    selectedStage: "",
    collection,
    details: h("p", null, "Details"),
    children: h("p", null, "Tasks"),
  });
  assert.match(work.html, /data-title="Milestone" data-description="Work"/);
  assert.match(work.html, /Summary/);
  assert.match(work.html, /data-stage-list="Stages" data-selected=""/);
  assert.match(work.html, /<span>All<\/span><span>Doing<\/span>/);
  assert.match(work.html, /data-work-collection="Tasks" data-rows="2"/);
  assert.match(work.html, /Details/);
  const shell = renderUI(WorkCollection, {
    collection,
    title: "Tasks",
    actions: h("span", null, "Act"),
    children: h("p", null, "After"),
  });
  assert.match(shell.html, /data-variant="section"/);
  assert.match(shell.html, /data-rows="2" data-filter=""/);
  assert.match(shell.html, /<p>After<\/p>/);
});

void test("event feed shows header and filtering outside embedded mode", () => {
  const feed = renderUI(EventFeed, {
    title: "Events",
    description: "History",
    collection,
    filters: "Filters",
    notice: h("p", null, "Notice"),
  });
  assert.match(feed.html, /data-title="Events" data-description="History"/);
  assert.match(feed.html, /<p>Notice<\/p>/);
  assert.match(feed.html, /data-filter="Filters"/);
  const embedded = renderUI(EventFeed, { embedded: true, title: "Events", collection });
  assert.doesNotMatch(embedded.html, /data-title=/);
});

void test("workspace settings renders mobile index and section-only mode", () => {
  const sections = [
    { id: "profile", label: "Profile", description: "You", href: "#profile" },
    { id: "admin", label: "Admin", group: "admin" as const },
  ];
  const settings = renderUI(WorkspaceSettings, {
    title: "Settings",
    access: "user",
    headingId: "custom-heading",
    sections,
    children: h("p", null, "Panels"),
  });
  assert.match(settings.html, /id="custom-heading"/);
  assert.match(settings.html, /data-settings-mobile-group="personal"/);
  assert.doesNotMatch(settings.html, /data-settings-mobile-group="admin"/);
  assert.match(settings.html, /data-href="#profile">Profile/);
  assert.match(settings.html, /<p>Panels<\/p>/);
  const showing = renderUI(WorkspaceSettings, {
    title: "Settings",
    access: "admin",
    showingSection: true,
    sections: [{ id: "admin", label: "Admin", group: "admin" as const }],
    children: h("p", null, "Section"),
  });
  assert.doesNotMatch(showing.html, /settings-mobile-index/);
  assert.match(showing.html, /<p>Section<\/p>/);
});

void test("automation workspace renders header tabs notice actions and body", () => {
  const automation = renderUI(AutomationWorkspace, {
    title: "Automations",
    activeTab: "rules",
    tabs: [
      { id: "rules", label: "Rules" },
      { id: "runs", label: "Runs" },
    ],
    actions: h("span", null, "Create"),
    notice: h("p", null, "Notice"),
    children: h("p", null, "Body"),
  });
  assert.match(automation.html, /data-title="Automations"/);
  assert.match(automation.html, /data-tabs="rules"><span>Rules<\/span><span>Runs<\/span>/);
  assert.match(automation.html, /Notice/);
  assert.match(automation.html, /<p>Body<\/p>/);
});

void test("stage item and stage list render states and filtering controls", () => {
  const stage = {
    id: "s1",
    label: "Doing",
    active: true,
    done: true,
    count: 3,
    meta: "owner",
    progress: { value: 1, max: 2 },
  };
  const item = renderUI(StageItem, { item: stage });
  assert.match(item.html, /data-stage-active="true"/);
  assert.match(item.html, /data-variant="default"[^>]*>Doing/);
  assert.match(item.html, /data-badge="code">Done/);
  assert.match(item.html, /data-badge="outline">3/);
  assert.match(item.html, /owner/);
  assert.match(item.html, /1 of 2/);
  const disabled = renderUI(StageItem, { item: { id: "s2", label: "Done", disabled: true } });
  assert.match(disabled.html, /disabled=""/);
  const labels = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta"];
  const items = labels.map((label, n) => ({ id: "s" + String(n + 1), label }));
  const list = renderUI(StageList, { label: "Stages", selected: "s2", filterLabel: "Find", items });
  assert.equal((list.calls["ui.input"] ?? []).length, 1);
  const stageCalls = list.calls["ui.stage-item"] ?? [];
  assert.equal(stageCalls.length, 7);
  const second = stageCalls.at(1);
  assert.ok(second);
  assert.equal((second.item as { active?: boolean }).active, true);
  assert.equal(renderUI(StageList, { label: "Stages", items: [] }).html, "");
});

const actions: ObjectEditActions = {
  loaded: {
    translation: {
      status: "none",
      contentLanguage: "en",
      targetLang: "en",
      overlayRevision: 0,
      translatableFields: [],
      rawEntries: {},
      freshFields: [],
      staleFields: [],
    },
    model: {
      ref: { entityKind: "task", id: "fixture" },
      owner: "task",
      revision: 1,
      title: "Task",
      schema: {
        entityType: "task",
        kind: "task",
        titleField: "title",
        fieldRules: {},
        bodyFields: [],
        acceptsBlocks: false,
      },
      properties: {},
      body: [],
      relations: [],
    },
    prefix: "task",
    rawSchema: {},
    outgoing: [],
    incoming: [],
    rawEntity: {},
    binding: {
      owner: "task",
      entityKind: "task",
      listOperation: "task.list",
      detail: { operation: "task.get", idField: "id", inputField: "id" },
      collection: { space: "Work", label: "Tasks", columns: ["title"] },
      canUpdate: false,
    },
  },
  canEdit: true,
  canEditObject: false,
  canWriteTranslation: false,
  editing: true,
  onToggleEdit: () => undefined,
  onCloseEdit: () => undefined,
  onChanged: () => undefined,
};

void test("object edit dialog body renders through ui.detail-inspector", () => {
  const Probe = ({ context, props }: UiReactComponentProps<{ actions: ObjectEditActions }>) =>
    h(TitleActions, { context, actions: props?.actions ?? actions });
  const view = renderUI(
    Probe,
    { actions },
    {
      "ui.dialog": (p) =>
        h(
          "div",
          { "data-dialog": String(p.title), "data-open": String(p.open) },
          p.trigger as ReactNode,
          p.children as ReactNode,
        ),
      "ui.detail-inspector": (p) => h("div", { "data-detail-inspector": "1" }, p.form as ReactNode),
    },
  );
  assert.match(view.html, /data-dialog="Edit translation \(en\)" data-open="true"/);
  assert.match(view.html, /data-detail-inspector="1"/);
});
