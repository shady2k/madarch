import "../plugins/renderer/mermaid/src/dom-init.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentRender, UiContribution } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import spaceSwitcher from "../plugins/ui/space-switcher/src/browser.ts";
import searchComponent from "../plugins/ui/search/src/browser.ts";
import tabsComponent from "../plugins/ui/tabs/src/browser.ts";
import provenanceBadge from "../plugins/ui/provenance-badge/src/browser.ts";
import { ALT_SEARCH_MARKER, HOME_PAGE, createAltSearchPlugin, createUiServer } from "./ui-components-fixture.ts";

const OPS: OperationDescriptor[] = [
  {
    name: "fixture.entities",
    owner: "fixture",
    description: "Entities",
    collection: { space: "Core", label: "Entities", columns: ["title"] },
  },
  {
    name: "fixture.glossary",
    owner: "fixture",
    description: "Glossary",
    collection: { space: "Docs", label: "Glossary", columns: ["term"] },
  },
];

const invoke = (operation: string): Promise<unknown> => {
  if (operation === "fixture.entities") {
    return Promise.resolve({
      items: [
        { id: "e1", title: "Kernel Core", summary: "Microkernel runtime" },
        { id: "e2", title: "Web Gateway", summary: "HTTP shell" },
      ],
    });
  }
  if (operation === "fixture.glossary") {
    return Promise.resolve({
      items: [
        {
          id: "g1",
          entityType: "glossary-term",
          term: "Provenance",
          definition: "Verifiable origin and check timestamp of a fact.",
        },
      ],
    });
  }
  return Promise.reject(new Error(`Unexpected operation ${operation}`));
};

function makeSlots(searchImpl: UiComponentRender = searchComponent) {
  return loadSlots([
    { slot: "page.v1", url: "/ui/0.js", pageId: "home", page: HOME_PAGE },
    { slot: "component.v1", url: "/ui/1.js", componentId: "ui.space-switcher", render: spaceSwitcher },
    { slot: "component.v1", url: "/ui/2.js", componentId: "ui.search", render: searchImpl },
    { slot: "component.v1", url: "/ui/3.js", componentId: "ui.tabs", render: tabsComponent },
    { slot: "component.v1", url: "/ui/4.js", componentId: "ui.provenance-badge", render: provenanceBadge },
  ]);
}

function assertSwitchersAndTabs(rendered: HTMLElement): void {
  const switchers = rendered.querySelectorAll<HTMLSelectElement>(".ui-space-switcher select");
  assert.equal(switchers.length, 2);
  assert.notEqual(switchers[0]?.id, switchers[1]?.id);
  const changed: string[] = [];
  rendered.addEventListener("madarch:space-change", (event) => {
    changed.push((event as CustomEvent<{ space: string }>).detail.space);
  });
  const first = switchers[0];
  assert.ok(first);
  first.value = "Docs";
  first.dispatchEvent(new Event("change"));
  assert.deepEqual(changed, ["Docs"]);

  const tabItems = rendered.querySelectorAll<HTMLAnchorElement>("[role='tab']");
  assert.equal(tabItems.length, 2);
  assert.equal(rendered.querySelector("[data-instance-id='main-tabs']")?.getAttribute("role"), "tablist");
}

void test("renders two instances of the same UI component with distinct bound data", async () => {
  const rendered = await makeSlots().renderPage("home", OPS, invoke, new AbortController().signal);
  assert.ok(rendered);
  assert.equal(rendered.querySelectorAll("[data-component-id='ui.search']").length, 2);
  const entitySearch = rendered.querySelector<HTMLElement>("[data-instance-id='search-entities']");
  const glossarySearch = rendered.querySelector<HTMLElement>("[data-instance-id='search-glossary']");
  assert.ok(entitySearch && glossarySearch);
  assert.match(entitySearch.textContent, /Kernel Core/);
  assert.doesNotMatch(entitySearch.textContent, /Provenance/);
  assert.match(glossarySearch.textContent, /Provenance/);
  assert.doesNotMatch(glossarySearch.textContent, /Kernel Core/);
  assert.ok(glossarySearch.querySelector("[data-search-group='glossary']"));
  assertSwitchersAndTabs(rendered);
});

void test("provenance-badge shows commit, date, tooltip, and honest unknown values", async () => {
  const rendered = await makeSlots().renderPage("home", OPS, invoke, new AbortController().signal);
  assert.ok(rendered);
  const verified = rendered.querySelector<HTMLElement>("[data-instance-id='badge-verified']");
  const unknown = rendered.querySelector<HTMLElement>("[data-instance-id='badge-unknown']");
  assert.ok(verified && unknown);
  assert.equal(verified.dataset.freshness, "recorded");
  assert.match(verified.textContent, /53e09a87732d/);
  assert.match(verified.textContent, /2026-12-20T00:00:00Z/);
  const trigger = verified.querySelector<HTMLButtonElement>(".ui-glossary-term");
  const tooltip = verified.querySelector<HTMLElement>("[role='tooltip']");
  assert.ok(trigger && tooltip);
  assert.equal(tooltip.hidden, true);
  trigger.click();
  assert.equal(tooltip.hidden, false);
  assert.match(tooltip.textContent, /Verifiable origin/);
  trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(tooltip.hidden, true);
  assert.equal(unknown.dataset.freshness, "unknown");
  assert.equal(unknown.textContent.split("неизвестно").length - 1, 3);
});

async function fetchSearchAsset(port: number): Promise<{ readonly code: string; readonly home: unknown }> {
  const base = `http://127.0.0.1:${String(port)}`;
  const list = (await (await fetch(`${base}/api/ui`)).json()) as UiContribution[];
  const search = list.find((item) => item.componentId === "ui.search");
  assert.ok(search);
  const code = await (await fetch(`${base}${search.url}`)).text();
  return { code, home: list.find((item) => item.pageId === "home")?.page };
}

void test("replacing ui.search changes rendered output and served bundle without editing web or home page", async () => {
  const altSearch: UiComponentRender = (ctx) => {
    const query = typeof ctx.props?.query === "string" ? ctx.props.query : "";
    const node = document.createElement("div");
    node.dataset.altSearch = ALT_SEARCH_MARKER;
    node.textContent = `${ALT_SEARCH_MARKER}:${query}`;
    return node;
  };
  const rendered = await makeSlots(altSearch).renderPage("home", OPS, invoke, new AbortController().signal);
  assert.ok(rendered);
  const hits = rendered.querySelectorAll<HTMLElement>(`[data-alt-search="${ALT_SEARCH_MARKER}"]`);
  assert.equal(hits.length, 2);
  assert.equal(hits[0]?.textContent, `${ALT_SEARCH_MARKER}:kernel`);
  assert.equal(hits[1]?.textContent, `${ALT_SEARCH_MARKER}:provenance`);

  const alt = createAltSearchPlugin();
  const [serverA, serverB] = [createUiServer(17891), createUiServer(17892, alt)];
  try {
    await serverA.start();
    const resA = await fetchSearchAsset(17891);
    assert.doesNotMatch(resA.code, new RegExp(ALT_SEARCH_MARKER));
    assert.deepEqual(resA.home, HOME_PAGE);
    await serverA.stop();

    await serverB.start();
    const resB = await fetchSearchAsset(17892);
    assert.match(resB.code, new RegExp(ALT_SEARCH_MARKER));
    assert.deepEqual(resB.home, HOME_PAGE);
  } finally {
    await serverA.stop().catch(() => {});
    await serverB.stop().catch(() => {});
    alt.cleanup();
  }
});

void test("missing component and unauthorized data binding fail closed without breaking siblings", async () => {
  const slots = loadSlots([
    {
      slot: "page.v1",
      url: "/ui/0.js",
      pageId: "mixed",
      page: {
        id: "mixed",
        nodes: [
          { componentId: "ui.missing", instanceId: "m1" },
          { componentId: "ui.search", instanceId: "unauth", binding: { operation: "fixture.secret" } },
          { componentId: "ui.provenance-badge", instanceId: "ok", props: { source: "adr" } },
        ],
      },
    },
    { slot: "component.v1", url: "/ui/1.js", componentId: "ui.search", render: searchComponent },
    { slot: "component.v1", url: "/ui/2.js", componentId: "ui.provenance-badge", render: provenanceBadge },
  ]);
  const rendered = await slots.renderPage("mixed", OPS, invoke, new AbortController().signal);
  assert.ok(rendered);
  assert.equal(rendered.querySelectorAll("[role='alert']").length, 2);
  assert.match(rendered.querySelector("[data-instance-id='ok']")?.textContent ?? "", /Источник: adr/);
});
