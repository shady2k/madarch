import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { hashHref, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Badge from "../plugins/ui/badge/src/browser.tsx";
import Breadcrumb from "../plugins/ui/breadcrumb/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Charts from "../plugins/ui/charts/src/browser.tsx";
import { OpenPageTabs } from "../plugins/ui/shell/src/page-tabs.tsx";
import { ObjectHeader } from "../plugins/view/object-page/src/sections.tsx";
import { MilestoneWork } from "../plugins/view/tracker/src/work.tsx";
import { schema as milestoneSchema } from "../plugins/entity/milestone/src/schema.ts";
import milestoneRu from "../plugins/entity/milestone/locales/ru.json";
import milestoneEn from "../plugins/entity/milestone/locales/en.json";
import { OBJECT_STATUS_VARIANTS, STATUS_VARIANTS } from "../apps/madarch/src/web-view-config.ts";
import { badgeVariant } from "../plugins/ui/table/src/table-config.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const registry = {
  "ui.page-header": PageHeader,
  "ui.badge": Badge,
  "ui.breadcrumb": Breadcrumb,
  "ui.button": Button,
  "ui.card": Card,
  "ui.tabs": Tabs,
  "ui.disclosure": Disclosure,
  "ui.charts": Charts,
  "view.collection": () => null,
};

function makeContext(ops: UiComponentContext["operations"] = []): UiComponentContext {
  return {
    instanceId: "test",
    componentId: "ui.page-header",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(registry).map(([name, render]) => [name, { render, framework: "react" }])),
    ),
    operations: ops,
    invoke: () => Promise.resolve({}),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}

void test("PageHeader respects mb-0 override and applies 21px mobile H1 scale", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  try {
    await SharedReact.act(() => {
      root.replaceChildren(
        mountReactComponent(PageHeader, { ...makeContext(), props: { title: "Catalog", className: "mb-0" } }),
      );
    });
    const header = root.querySelector("header");
    const h1 = root.querySelector("h1");
    assert.ok(header);
    assert.ok(h1);
    assert.ok(!header.className.includes("mb-6"), header.className);
    assert.ok(header.className.includes("mb-0"), header.className);
    assert.ok(h1.className.includes("!text-[21px]"), h1.className);
    assert.ok(h1.className.includes("min-[741px]:!text-[26px]"), h1.className);
  } finally {
    root.remove();
  }
});

async function renderHeaderBadge(status: string, statusKey: string) {
  const root = document.createElement("div");
  document.body.append(root);
  const ctx = makeContext();
  try {
    await SharedReact.act(() => {
      const p = { context: ctx, operation: "milestone.list", label: "Вехи", title: "Этап 2", status, statusKey };
      const Wrap = () =>
        ObjectHeader({
          ...p,
          statusVariants: OBJECT_STATUS_VARIANTS,
          canEdit: false,
          editing: false,
          onToggleEdit: () => undefined,
        });
      root.replaceChildren(mountReactComponent(Wrap, ctx));
    });
    const badge = root.querySelector<HTMLElement>(".ui-badge");
    const h1 = root.querySelector("h1");
    assert.ok(badge && h1);
    return {
      variant: badge.dataset.variant,
      h1Class: h1.className,
      before: Boolean(badge.compareDocumentPosition(h1) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  } finally {
    root.remove();
  }
}

void test("ObjectHeader and table preserve declarative status badge variants", async () => {
  const done = await renderHeaderBadge("Завершено", "completed");
  assert.equal(done.variant, "code");
  assert.ok(done.before);
  assert.ok(done.h1Class.includes("!text-[21px]") && done.h1Class.includes("min-[741px]:!text-[26px]"));
  assert.ok(!done.h1Class.includes("lg:!text-[26px]"));
  assert.equal((await renderHeaderBadge("Активна", "active")).variant, "proc");
  assert.equal((await renderHeaderBadge("Принято", "accepted")).variant, "code");
  assert.equal((await renderHeaderBadge("Отменено", "cancelled")).variant, "attention");
  assert.equal(badgeVariant("accepted", STATUS_VARIANTS), "neutral");
  assert.equal(badgeVariant("cancelled", STATUS_VARIANTS), "neutral");
  assert.equal(badgeVariant("active", STATUS_VARIANTS), "code");
});

void test("OpenPageTabs uses pageTitles prop and ignores window event", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const route = ["collection", "milestone.list", "milestone-5fccc9bbd1"] as const;
  const routeKey = hashHref(...route);
  const ctx = makeContext([
    {
      name: "milestone.list",
      owner: "milestone",
      description: "",
      collection: { label: "Вехи", space: "Сущности", columns: ["name"] },
    },
  ]);
  const activePage = {
    pageId: "object",
    route,
    page: { id: "object", title: "Веха", nodes: [] },
  };
  try {
    await SharedReact.act(() => {
      const Wrap = () => OpenPageTabs({ context: ctx, route, activePage });
      root.replaceChildren(mountReactComponent(Wrap, ctx));
    });
    await SharedReact.act(() => {
      window.dispatchEvent(new CustomEvent("madarch:page-title", { detail: { routeKey, title: "Текущая веха" } }));
    });
    assert.equal(root.querySelector('[role="tab"]')?.textContent, "Веха · milestone-5fccc9bbd1");
    await SharedReact.act(() => {
      const Wrap = () => OpenPageTabs({ context: ctx, route, activePage, pageTitles: { [routeKey]: "Текущая веха" } });
      root.replaceChildren(mountReactComponent(Wrap, ctx));
    });
    assert.equal(root.querySelector('[role="tab"]')?.textContent, "Текущая веха");
  } finally {
    root.remove();
  }
});

void test("milestone schema supports criteria list and locales translate completed status", () => {
  assert.equal(milestoneSchema.fields.criteria.type, "text-list");
  assert.equal(milestoneSchema.fields.criterion.type, "text");
  assert.equal(milestoneRu["value-completed"], "Завершено");
  assert.equal(milestoneEn["value-completed"], "Completed");
});

void test("MilestoneWork preserves each non-empty criteria array item verbatim without splitting or stripping", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const ctx = makeContext();
  const criteria = ["Проверить права\nдля группы читателей", "2. Пункт договора выполнен", "   ", ""];
  try {
    await SharedReact.act(() => {
      const Wrap = () =>
        MilestoneWork({
          context: ctx,
          id: "milestone-1",
          criteria,
          criterion: "- Legacy line 1\n- Legacy line 2",
          date: undefined,
          revision: 1,
        });
      root.replaceChildren(mountReactComponent(Wrap, ctx));
    });
    const summary = root.querySelector(".ui-disclosure summary");
    assert.ok(summary?.textContent.includes("· 2"), summary?.textContent ?? "");
    const items = [...root.querySelectorAll(".ui-disclosure .ui-card-reading li span.font-medium:not(.ui-badge)")].map(
      (el) => el.textContent,
    );
    assert.deepEqual(items, ["Проверить права\nдля группы читателей", "2. Пункт договора выполнен"]);
  } finally {
    root.remove();
  }
});

void test("MilestoneWork splits lines and strips list markers only for legacy criterion string", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const ctx = makeContext();
  try {
    await SharedReact.act(() => {
      const Wrap = () =>
        MilestoneWork({
          context: ctx,
          id: "milestone-1",
          criteria: [],
          criterion: "- First check\n2. Second check",
          date: undefined,
          revision: 1,
        });
      root.replaceChildren(mountReactComponent(Wrap, ctx));
    });
    const summary = root.querySelector(".ui-disclosure summary");
    assert.ok(summary?.textContent.includes("· 2"), summary?.textContent ?? "");
    const items = [...root.querySelectorAll(".ui-disclosure .ui-card-reading li span.font-medium:not(.ui-badge)")].map(
      (el) => el.textContent,
    );
    assert.deepEqual(items, ["First check", "Second check"]);
  } finally {
    root.remove();
  }
});
