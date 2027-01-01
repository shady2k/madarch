import { eventsCatalogOperation } from "../packages/contracts/graph/src/operations.ts";
import PageLoadingPlugin from "../plugins/ui/page-loading/src/browser.tsx";
import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import CollectionView from "../plugins/ui/collection-view/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TableView from "../plugins/ui/table/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import DialogPlugin from "../plugins/ui/dialog/src/browser.tsx";
import SegmentedChoicePlugin from "../plugins/ui/segmented-choice/src/browser.tsx";
import ViewDescriptionPlugin from "../plugins/ui/view-description/src/browser.tsx";
import ViewInspectorPlugin from "../plugins/ui/view-inspector/src/browser.tsx";
import ViewOptionsPlugin from "../plugins/ui/view-options/src/browser.tsx";
import ViewSelectorPlugin from "../plugins/ui/view-selector/src/browser.tsx";
import ViewToolsPlugin from "../plugins/ui/view-tools/src/browser.tsx";
import Disclosure from "../plugins/ui/disclosure/src/browser.tsx";
import Form from "../plugins/ui/form/src/browser.tsx";
import { receiptResponseLabel, receiptValidationIssues, outcomeLabel } from "../plugins/page/logs/src/messages.ts";
import EventsView from "../plugins/page/logs/src/events.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.filter-bar", { render: FilterBarPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputPlugin, framework: "react" }],
    ["ui.collection-view", { render: CollectionView, framework: "react" }],
    ["ui.tabs", { render: TabsPlugin, framework: "react" }],
    ["ui.table", { render: TableView, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.dialog", { render: DialogPlugin, framework: "react" }],
    ["ui.segmented-choice", { render: SegmentedChoicePlugin, framework: "react" }],
    ["ui.view-description", { render: ViewDescriptionPlugin, framework: "react" }],
    ["ui.view-inspector", { render: ViewInspectorPlugin, framework: "react" }],
    ["ui.view-options", { render: ViewOptionsPlugin, framework: "react" }],
    ["ui.view-selector", { render: ViewSelectorPlugin, framework: "react" }],
    ["ui.view-tools", { render: ViewToolsPlugin, framework: "react" }],
    ["ui.disclosure", { render: Disclosure, framework: "react" }],
    ["ui.field-label", { render: Form, framework: "react" }],
    ["ui.page-loading", { render: PageLoadingPlugin, framework: "react" }],
  ]),
);

const OPS = [
  {
    name: "events.list",
    owner: "events-operations",
    description: "List events",
    locales: { en: { title: "List events" }, ru: { title: "Список событий" } },
  },
  {
    name: "events.catalog",
    owner: "events-operations",
    description: "Event catalog",
    locales: { en: { title: "Event catalog" }, ru: { title: "Каталог событий" } },
  },
  {
    name: "automation.run.list",
    owner: "automation-run-operations",
    description: "List automation runs",
    locales: { en: { title: "List automation runs" }, ru: { title: "Список запусков автоматизации" } },
  },
  {
    name: "translation.run",
    owner: "translation",
    description: "Run translation",
    locales: { en: { title: "Run translation" }, ru: { title: "Запуск перевода" } },
  },
  {
    name: "fill.run",
    owner: "fill",
    description: "Run fill",
    locales: { en: { title: "Run fill" }, ru: { title: "Запуск заполнения" } },
  },
];

const ITEMS = [
  {
    seq: 1,
    id: "e1",
    topic: "operation.receipt",
    entityType: "automation.run",
    entityId: "run-1",
    actor: "local",
    summary: "translation.run (committed)",
    audit: { actor: { kind: "automation", id: "automation-1", name: "automation" }, via: "automation:manual" },
    occurredAt: "2026-12-23T10:00:00Z",
    payload: { operation: "translation.run", mode: "write", outcome: "committed", actorId: "local" },
  },
  {
    seq: 2,
    id: "e2",
    topic: "operation.receipt",
    entityType: "automation.run",
    entityId: "run-2",
    actor: "local",
    summary: "translation.run (failed)",
    occurredAt: "2026-12-23T10:01:00Z",
    payload: { operation: "translation.run", mode: "write", outcome: "failed", actorId: "local" },
  },
  {
    seq: 3,
    id: "e3",
    topic: "operation.receipt",
    entityType: "automation.run",
    entityId: "run-3",
    actor: "local",
    summary: "fill.run (denied)",
    occurredAt: "2026-12-23T10:02:00Z",
    payload: { operation: "fill.run", mode: "write", outcome: "denied", actorId: "local" },
  },
  {
    seq: 4,
    id: "e4",
    topic: "graph.supported",
    entityId: "node:1",
    summary: "supported fact",
    occurredAt: "2026-12-23T10:03:00Z",
  },
  {
    seq: 5,
    id: "e5",
    topic: "graph.revoked",
    entityId: "node:2",
    summary: "revoked fact",
    occurredAt: "2026-12-23T10:04:00Z",
  },
  {
    seq: 6,
    id: "e6",
    topic: "entity.created",
    entityType: "task",
    entityId: "t-1",
    summary: "Visible Task",
    occurredAt: "2026-12-23T10:05:00Z",
  },
];

const CATALOG = [
  {
    topic: "operation.receipt",
    owner: "operation-receipts",
    triggerable: false,
    locales: { en: { title: "Operation" }, ru: { title: "Операция" } },
  },
  {
    topic: "graph.supported",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Fact recorded" }, ru: { title: "Факт записан" } },
  },
  {
    topic: "graph.revoked",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Fact retracted" }, ru: { title: "Факт отозван" } },
  },
  {
    topic: "entity.created",
    owner: "system.graph",
    triggerable: true,
    locales: { en: { title: "Created" }, ru: { title: "Создано" } },
  },
];
const flush = () => new Promise((r) => setTimeout(r, 20));
async function mount(): Promise<HTMLElement> {
  const invoke: UiComponentContext["invoke"] = (name, input) => {
    if (name === eventsCatalogOperation.name) return Promise.resolve({ items: CATALOG });
    const { category } = input as { category: string };
    return Promise.resolve({
      items:
        category === "errors"
          ? ITEMS.filter((item) => item.payload && ["failed", "denied"].includes(item.payload.outcome))
          : ITEMS,
    });
  };
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(EventsView, {
      instanceId: "ev-loc",
      componentId: "page.events",
      operations: OPS,
      invoke,
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await flush();
  });
  assert.ok(el);
  return el;
}

const openFilters = async (el: HTMLElement) => {
  const btn = el.querySelector<HTMLElement>('[data-testid="view-tool-filters"]');
  assert.ok(btn, "Expected Filters tool button");
  await SharedReact.act(() => {
    btn.click();
  });
};

const clickByText = async (el: HTMLElement, re: RegExp) => {
  const btn = [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((b) => re.test(b.textContent));
  assert.ok(btn, `Expected button matching ${String(re)}`);
  await SharedReact.act(() => {
    btn.click();
  });
};

async function assertRussianFeed() {
  localStorage.setItem("madarch.language", "ru");
  await bootLocalization({});
  const ru = await mount();
  await openFilters(ru);
  assert.ok([...ru.querySelectorAll("label")].some((label) => label.textContent.trim() === "Исполнитель"));
  assert.ok(ru.textContent.includes("Visible Task"));
  assert.ok(ru.textContent.includes("Запись данных"));
  const attention = [...ru.querySelectorAll('[data-variant="attention"]')].map((item) => item.textContent);
  assert.ok(attention.some((text) => /Ошибка/i.test(text)));
  assert.match(ru.textContent, /Запись данных.*отклонено/is);
  assert.ok(ru.textContent.includes("Операция"));
  assert.ok(ru.textContent.includes("Автоматизация"));
  assert.ok(ru.textContent.includes("Локально"));
  assert.doesNotMatch(ru.textContent, /translation\.run \(committed\)/);
  assert.doesNotMatch(ru.textContent, /Запуск перевода \(выполнено\)/);
  assert.match(ru.textContent, /вручную/);
  assert.doesNotMatch(ru.textContent, /operation\.receipt|automation:manual/);
  assert.doesNotMatch(ru.textContent, /automation\.run/);
  await clickByText(ru, /^Ошибки$/);
  assert.doesNotMatch(ru.textContent, /Visible Task/);
  await clickByText(ru, /^Все$/);
  assert.match(ru.textContent, /Visible Task/);
}

async function assertEnglishFeed() {
  localStorage.setItem("madarch.language", "en");
  await bootLocalization({});
  const en = await mount();
  await openFilters(en);
  assert.ok([...en.querySelectorAll("label")].some((label) => label.textContent.trim() === "Executor"));
  assert.match(en.textContent, /Write data.*error/is);
  assert.match(en.textContent, /Write data.*denied/is);
  assert.ok(en.textContent.includes("Operation"));
  assert.ok(en.textContent.includes("Automation"));
  assert.ok(en.textContent.includes("Local"));
  assert.doesNotMatch(en.textContent, /Run translation \(committed\)/);
}

void test("EventsView localizes receipts, outcomes, actors, system types and filters categories (ru/en)", async () => {
  const [prior, pref, lang] = [localization(), localStorage.getItem("madarch.language"), document.documentElement.lang];
  try {
    await assertRussianFeed();
    await assertEnglishFeed();
  } finally {
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});

void test("client cancellation labels are localized in EN and RU", async () => {
  const prior = localization();
  try {
    await bootLocalization({});
    const i18n = localization();
    assert.ok(i18n);
    const receipt = { topic: "operation.receipt", payload: { response: { kind: "aborted" } } };
    for (const [lang, expected] of [
      ["en", "Cancelled by client"],
      ["ru", "Отменено клиентом"],
    ] as const) {
      i18n.select(lang);
      assert.equal(outcomeLabel("aborted"), expected);
      assert.equal(receiptResponseLabel(receipt), expected);
    }
  } finally {
    installLocalization(prior);
  }
});

void test("event receipts surface only bounded validation issue summaries", () => {
  const event = {
    topic: "operation.receipt",
    payload: {
      response: {
        kind: "validation",
        issues: [
          {
            path: "$.requestId",
            code: "required",
            message: 'missing required field "requestId"',
            fix: 'add the required field "requestId"',
          },
          { path: "", code: "type", message: "bad", fix: "fix" },
          { path: "$.goal", code: "type", message: "x".repeat(500), fix: "fix it" },
        ],
      },
    },
  };
  const issues = receiptValidationIssues(event);
  assert.equal(issues.length, 2);
  assert.equal(issues[0]?.path, "$.requestId");
  assert.equal(issues[1]?.message.length, 240);
  assert.deepEqual(receiptValidationIssues({ topic: "graph.supported", payload: event.payload }), []);
  assert.deepEqual(
    receiptValidationIssues({ topic: "operation.receipt", payload: { response: { kind: "denied", issues: [] } } }),
    [],
  );
});

void test("the evidence rollback summary is localized in Russian", async () => {
  const prior = localization();
  try {
    await bootLocalization({});
    localization()?.select("ru");
    assert.deepEqual(
      receiptValidationIssues({
        topic: "operation.receipt",
        payload: {
          operation: "graph.apply-evidence",
          response: {
            kind: "validation",
            issues: [{ path: "writes[0]", code: "outside_batch", message: "English", fix: "English fix" }],
          },
        },
      }),
      [
        {
          path: "writes[0]",
          code: "outside_batch",
          message: "Операция недоступна в этом пакете.",
          fix: "Выберите поддерживаемую операцию записи.",
        },
      ],
    );
  } finally {
    installLocalization(prior);
  }
});
