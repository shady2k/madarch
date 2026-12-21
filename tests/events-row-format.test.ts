import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FilterBarPlugin from "../plugins/ui/filter-bar/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import SkeletonPlugin from "../plugins/ui/skeleton/src/browser.tsx";
import EventsView from "../plugins/view/logs/src/events.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.alert", { render: AlertPlugin, framework: "react" }],
    ["ui.badge", { render: BadgePlugin, framework: "react" }],
    ["ui.button", { render: ButtonPlugin, framework: "react" }],
    ["ui.card", { render: CardPlugin, framework: "react" }],
    ["ui.disclosure", { render: DisclosurePlugin, framework: "react" }],
    ["ui.filter-bar", { render: FilterBarPlugin, framework: "react" }],
    ["ui.icon", { render: IconPlugin, framework: "react" }],
    ["ui.input", { render: InputPlugin, framework: "react" }],
    ["ui.page-header", { render: PageHeaderPlugin, framework: "react" }],
    ["ui.skeleton", { render: SkeletonPlugin, framework: "react" }],
  ]),
);

const OPS = [
  { name: "events.list", owner: "events-operations", description: "List events" },
  { name: "component.list", owner: "component", description: "List components" },
];

const RAW_REL = "depends_on:component-alpha-0123456789:component-beta-9876543210";
const EVENT = {
  seq: 1,
  id: "ev-1",
  topic: "relation.created",
  entityType: "component",
  entityId: RAW_REL,
  summary: RAW_REL,
  actor: "alice",
  occurredAt: "2026-12-21T10:30:00Z",
};

const invoke = (name: string): Promise<unknown> => {
  if (name === "events.list") return Promise.resolve({ items: [EVENT] });
  if (name === "component.list") {
    return Promise.resolve({
      items: [
        { id: "component-alpha-0123456789", name: "API Gateway" },
        { id: "component-beta-9876543210", name: "Auth Service" },
      ],
    });
  }
  return Promise.resolve({ items: [] });
};

async function mountEvents(): Promise<HTMLElement> {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(EventsView, {
      instanceId: "ev-format",
      componentId: "view.events",
      operations: OPS,
      invoke,
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
    });
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(el);
  return el;
}

void test("EventsView resolves relation endpoint names, wraps long text, and formats dates in active locale", async () => {
  const prior = localization();
  const pref = localStorage.getItem("madarch.language");
  const lang = document.documentElement.lang;
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    const ruEl = await mountEvents();
    const ruHeading = ruEl.querySelector("section.ui-card h3");
    assert.ok(ruHeading);
    assert.equal(ruHeading.textContent, "depends on: API Gateway → Auth Service");
    assert.match(ruHeading.className, /\[overflow-wrap:anywhere\]/);
    assert.match(ruHeading.className, /\bmin-w-0\b/);
    const expectedRu = new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(EVENT.occurredAt),
    );
    assert.equal(ruEl.querySelector("time")?.textContent, expectedRu);

    localStorage.setItem("madarch.language", "en");
    await bootLocalization({});
    const enEl = await mountEvents();
    const expectedEn = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(EVENT.occurredAt),
    );
    assert.equal(enEl.querySelector("time")?.textContent, expectedEn);
  } finally {
    installLocalization(prior);
    document.documentElement.lang = lang;
    if (pref === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", pref);
  }
});
