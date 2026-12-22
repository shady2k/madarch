import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import Home from "../plugins/view/home/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookup = createComponentLookup(
  new Map([
    ["ui.card", { render: Card, framework: "react" }],
    ["ui.icon", { render: Icon, framework: "react" }],
    ["ui.page-header", { render: PageHeader, framework: "react" }],
    ["ui.tabs", { render: Tabs, framework: "react" }],
  ]),
);

const op = (name: string, label?: string) => ({
  name,
  owner: name.split(".")[0] ?? name,
  description: name,
  ...(label ? { collection: { space: "S", label, columns: ["title"] } } : {}),
});

async function mountHome(operations: UiComponentContext["operations"], invoke: UiComponentContext["invoke"]) {
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = mountReactComponent(Home, {
      instanceId: "home-reg",
      componentId: "view.home",
      operations,
      invoke,
      signal: new AbortController().signal,
      renderBlock: () => document.createElement("div"),
      renderComponent: () => Promise.resolve(document.createElement("div")),
      component: lookup,
      props: PRODUCT_MANAGEMENT_PRESET.views.home,
    });
    await new Promise((r) => setTimeout(r, 20));
  });
  assert.ok(el);
  return el;
}

const cardByTitle = (root: HTMLElement, title: string) =>
  [...root.querySelectorAll("section.home-reading-group")].find((s) => s.querySelector("h3")?.textContent === title);

void test("ProjectMap renders Files card for populated, empty, error and omits when unregistered", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  try {
    const ops = [op("file.list", "Files")];
    const populated = await mountHome(ops, (name) =>
      Promise.resolve(name === "file.list" ? { items: [{ id: "f-1", path: "src/app.ts" }] } : { items: [] }),
    );
    const filesCard = cardByTitle(populated, "Files");
    assert.ok(filesCard);
    assert.ok(filesCard.textContent.includes("src/app.ts"));
    assert.equal(filesCard.getAttribute("data-variant"), "reading");
    assert.equal(filesCard.classList.contains("ui-card"), false);
    assert.ok(filesCard.querySelector('a[href^="#collection/file.list/"] svg'));

    const empty = await mountHome(ops, () => Promise.resolve({ items: [] }));
    assert.ok(cardByTitle(empty, "Files")?.textContent.includes("No records yet."));

    const failed = await mountHome(ops, (name) =>
      name === "file.list" ? Promise.reject(new Error("boom")) : Promise.resolve({ items: [] }),
    );
    assert.ok(cardByTitle(failed, "Files")?.textContent.includes("Couldn't load records."));

    const missing = await mountHome([], () => Promise.resolve({ items: [] }));
    assert.equal(cardByTitle(missing, "Files"), undefined);
  } finally {
    location.hash = prev;
  }
});

void test("ProjectMap displays both component and diagram architecture cards when registered", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  try {
    const ops = [op("component.list", "Components"), op("diagram.list", "Diagrams")];
    const el = await mountHome(ops, (name) => {
      if (name === "component.list") return Promise.resolve({ items: [{ id: "cmp-1", title: "API Gateway" }] });
      if (name === "diagram.list") return Promise.resolve({ items: [{ id: "dgm-1", title: "System Map" }] });
      return Promise.resolve({ items: [] });
    });
    assert.ok(cardByTitle(el, "Components")?.textContent.includes("API Gateway"));
    assert.ok(cardByTitle(el, "Diagrams")?.textContent.includes("System Map"));
  } finally {
    location.hash = prev;
  }
});

void test("What changed includes fresh ADR past card limit of 5 when event log is empty", async () => {
  const prev = location.hash;
  location.hash = "#page/home";
  const adrs = Array.from({ length: 6 }, (_, i) => ({
    id: `adr-${String(i + 1)}`,
    title: `Decision ${String(i + 1)}`,
    updatedAt: `2026-12-0${String(i + 1)}T00:00:00Z`,
  }));
  const calls: Array<[string, unknown]> = [];
  try {
    const el = await mountHome([op("adr.list"), op("events.list")], (name, input) => {
      calls.push([name, input]);
      if (name === "adr.list") {
        const lim = (input as { limit?: number } | undefined)?.limit ?? 100;
        return Promise.resolve({ items: adrs.slice(0, lim) });
      }
      return Promise.resolve({ items: [] });
    });
    const mapLinks = [...(cardByTitle(el, "Decisions")?.querySelectorAll("li") ?? [])];
    assert.equal(mapLinks.length, 5);
    const changesTab = el.querySelector<HTMLElement>('[data-tab-id="changes"]');
    assert.ok(changesTab);
    await SharedReact.act(async () => {
      changesTab.click();
      await Promise.resolve();
    });
    const panel = el.querySelector('[role="tabpanel"]');
    const first = panel?.querySelector("li")?.textContent;
    assert.ok(first?.includes("Decision 6"));
    assert.ok(calls.some(([n, i]) => n === "adr.list" && !(i as { limit?: number } | undefined)?.limit));
  } finally {
    location.hash = prev;
  }
});
