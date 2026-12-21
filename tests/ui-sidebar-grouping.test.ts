import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const makeOp = (name: string, space: string, label: string): OperationDescriptor => ({
  name,
  owner: name.split(".")[0] ?? name,
  description: label,
  collection: { space, label, columns: ["title"] },
});

const SAMPLE_ENTITIES = [
  ["host.list", "Хосты"],
  ["database.list", "Базы данных"],
  ["file.list", "Файлы"],
  ["component.list", "Компоненты"],
  ["document.list", "Документы"],
  ["person.list", "Люди"],
  ["adr.list", "ADR"],
  ["requirement.list", "Требования"],
  ["task.list", "Задачи"],
  ["milestone.list", "Вехи"],
  ["custom-widget.list", "Виджеты"],
] as const;

const RU_ORDER = [
  ["tasks", "Задачи"],
  ["requirements", "Требования"],
  ["rnd", "НИОКР"],
  ["organization", "Организация"],
  ["documentation", "Документация"],
  ["architecture", "Архитектура"],
  ["code", "Код"],
  ["data", "Данные"],
  ["infrastructure", "Инфраструктура"],
  ["other", "Прочее"],
] as const;

const EN_ORDER = [
  ["tasks", "Tasks"],
  ["requirements", "Requirements"],
  ["rnd", "R&D"],
  ["organization", "Organization"],
  ["documentation", "Documentation"],
  ["architecture", "Architecture"],
  ["code", "Code"],
  ["data", "Data"],
  ["infrastructure", "Infrastructure"],
  ["other", "Other"],
] as const;

function makeSlots() {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/4.js", componentId: "nav.sidebar", render: SidebarPlugin },
  ]);
}

async function mountSidebar(
  ops: readonly OperationDescriptor[],
  lang: "ru" | "en",
  props: Record<string, unknown> = {},
  counts: Readonly<Record<string, number>> = {},
) {
  const prev = localization();
  const prevLang = document.documentElement.lang;
  const prevStored = localStorage.getItem("madarch.language");
  localStorage.setItem("madarch.language", lang);
  await bootLocalization({});
  document.documentElement.lang = lang;
  const slots = makeSlots();
  const allOps = [...ops, { name: "graph.counts", owner: "graph", description: "Counts" }];
  const invoke = (op: string) => Promise.resolve(op === "graph.counts" ? counts : { items: [] });
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "nav.sidebar", instanceId: "nav-group-test", props },
      allOps,
      invoke,
      new AbortController().signal,
    );
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.ok(el);
  return {
    el,
    restore() {
      if (prevStored === null) localStorage.removeItem("madarch.language");
      else localStorage.setItem("madarch.language", prevStored);
      installLocalization(prev);
      document.documentElement.lang = prevLang;
    },
  };
}

function readSections(root: HTMLElement) {
  return [...root.querySelectorAll("section[data-space]")].map((sec) => ({
    key: sec.getAttribute("data-space"),
    label: sec.querySelector("button.nav-group")?.textContent.trim(),
    items: [...sec.querySelectorAll("a.nav-link")].map((a) => a.getAttribute("href")),
  }));
}

void test("nav.sidebar groups Russian entities by area instead of Entities", async () => {
  const ops = SAMPLE_ENTITIES.map(([name, label]) => makeOp(name, "Сущности", label));
  const counts = {
    "requirement.list": 4,
    "component.list": 2,
    "file.list": 9,
    "database.list": 1,
  };
  const mounted = await mountSidebar(ops, "ru", {}, counts);
  try {
    const sections = readSections(mounted.el);
    assert.deepEqual(
      sections.map((s) => [s.key, s.label]),
      RU_ORDER.map(([k, l]) => [k, l]),
    );
    assert.equal(mounted.el.textContent.includes("Сущности"), false);
    assert.equal(mounted.el.textContent.includes("ENTITIES"), false);
    assert.equal(mounted.el.textContent.includes("Tasks"), false);
    const taskSection = mounted.el.querySelector('section[data-space="tasks"]');
    const taskLinks = [...(taskSection?.querySelectorAll("a.nav-link") ?? [])].map((a) => a.textContent.trim());
    assert.deepEqual(taskLinks, ["Вехи", "Задачи"]);
    const facet = (key: string) =>
      mounted.el.querySelector(`section[data-space="${key}"] .nav-count`)?.getAttribute("data-facet");
    assert.equal(facet("requirements"), "key");
    assert.equal(facet("architecture"), "arch");
    assert.equal(facet("code"), "code");
    assert.equal(facet("data"), "code");
  } finally {
    mounted.restore();
  }
});

void test("nav.sidebar groups English entities, omits empty areas, and toggles independently", async () => {
  const ops = [
    makeOp("task.list", "Entities", "Tasks"),
    makeOp("adr.list", "Entities", "ADRs"),
    makeOp("document.list", "Entities", "Documents"),
  ];
  const mounted = await mountSidebar(ops, "en");
  try {
    const sections = readSections(mounted.el);
    assert.deepEqual(
      sections.map((s) => [s.key, s.label]),
      EN_ORDER.filter(([k]) => k === "tasks" || k === "rnd" || k === "documentation").map(([k, l]) => [k, l]),
    );
    assert.equal(mounted.el.textContent.includes("Entities"), false);
    const btn = mounted.el.querySelector<HTMLButtonElement>('section[data-space="tasks"] button.nav-group');
    const list = mounted.el.querySelector<HTMLUListElement>('section[data-space="tasks"] ul');
    const rndList = mounted.el.querySelector<HTMLUListElement>('section[data-space="rnd"] ul');
    assert.ok(btn && list && rndList);
    assert.equal(list.hidden, false);
    await SharedReact.act(() => {
      btn.click();
    });
    assert.equal(btn.getAttribute("aria-expanded"), "false");
    assert.equal(list.hidden, true);
    assert.equal(rndList.hidden, false);
  } finally {
    mounted.restore();
  }
});

async function assertSelectedKeys(
  ops: readonly OperationDescriptor[],
  selectedSpace: string | undefined,
  expected: readonly string[],
) {
  const props = selectedSpace ? { selectedSpace } : {};
  const mounted = await mountSidebar(ops, "ru", props);
  try {
    assert.deepEqual(
      readSections(mounted.el).map((s) => s.key),
      expected,
    );
  } finally {
    mounted.restore();
  }
}

void test("nav.sidebar preserves custom spaces and filters by space or area", async () => {
  const ops = [
    makeOp("task.list", "Сущности", "Задачи"),
    makeOp("adr.list", "Сущности", "ADR"),
    makeOp("fixture.entities", "Core", "Entities"),
    makeOp("docs.list", "Docs", "Guides"),
  ];
  await assertSelectedKeys(ops, undefined, ["tasks", "rnd", "Core", "Docs"]);
  await assertSelectedKeys(ops, "Сущности", ["tasks", "rnd"]);
  await assertSelectedKeys(ops, "Core", ["Core"]);
  await assertSelectedKeys(ops, "tasks", ["tasks"]);
});
