import { z } from "zod";
import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import "./dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SharedReact } from "./ui-platform-widgets.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentRender, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import spaceSwitcher from "../plugins/ui/space-switcher/src/browser.tsx";
import searchComponent from "../plugins/ui/search/src/browser.tsx";
import inputComponent from "../plugins/ui/input/src/browser.tsx";
import buttonComponent from "../plugins/ui/button/src/browser.tsx";
import badgeComponent from "../plugins/ui/badge/src/browser.tsx";
import iconComponent from "../plugins/ui/icon/src/browser.tsx";
import choiceMenuComponent from "../plugins/ui/choice-menu/src/browser.tsx";
import tabsComponent from "../plugins/ui/tabs/src/browser.tsx";
import provenanceBadge from "../plugins/ui/provenance-badge/src/browser.tsx";
import { ALT_SEARCH_MARKER, HOME_PAGE, createAltSearchPlugin, createUiServer } from "./ui-components-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entitiesOp = defineEntityTestOperation("fixture.entities", graphRow);
const glossaryOp = defineEntityTestOperation("fixture.glossary", graphRow);

const OPS: OperationDescriptor[] = [
  {
    name: entitiesOp.name,
    owner: "fixture",
    description: "Entities",
    entityKind: "entity",
    collection: { space: "Core", label: "Entities", columns: ["title"] },
  },
  {
    name: glossaryOp.name,
    owner: "fixture",
    description: "Glossary",
    entityKind: "glossary-term",
    collection: { space: "Docs", label: "Glossary", columns: ["term"], titleField: "term", summaryField: "definition" },
  },
];

const invoke = (operation: string): Promise<GraphRow> => {
  if (operation === entitiesOp.name) {
    return Promise.resolve({
      items: [
        { id: "e1", title: "Kernel Core", summary: "Microkernel runtime" },
        { id: "e2", title: "Web Gateway", summary: "HTTP shell" },
      ],
    });
  }
  if (operation === glossaryOp.name) {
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

const SEARCH_HOME_PAGE = {
  ...HOME_PAGE,
  nodes: HOME_PAGE.nodes.map((node) =>
    node.instanceId === "search-glossary"
      ? {
          ...node,
          props: {
            query: "provenance",
            placeholder: "Search glossary",
            glossaryOperation: "fixture.glossary",
            collections: {
              "fixture.glossary": { navigation: { searchGroup: { key: "glossary", labelKey: "glossary" } } },
            },
          },
        }
      : node,
  ),
};

function makeSlots(
  searchImpl: UiComponentRender | UiReactComponent = searchComponent,
  searchFramework: "dom" | "react" = "react",
) {
  return loadSlots([
    { slot: "page", version: "1.0.0", url: "/ui/0.js", pageId: "home", page: SEARCH_HOME_PAGE },
    { ...reactSlot, url: "/ui/1.js", componentId: "ui.space-switcher", render: spaceSwitcher },
    {
      slot: "component",
      version: "1.0.0",
      url: "/ui/2.js",
      componentId: "ui.search",
      framework: searchFramework,
      render: searchImpl,
    },
    { ...reactSlot, url: "/ui/3.js", componentId: "ui.tabs", render: tabsComponent },
    { ...reactSlot, url: "/ui/4.js", componentId: "ui.provenance-badge", render: provenanceBadge },
    { ...reactSlot, url: "/ui/5.js", componentId: "ui.input", render: inputComponent },
    { ...reactSlot, url: "/ui/6.js", componentId: "ui.button", render: buttonComponent },
    { ...reactSlot, url: "/ui/7.js", componentId: "ui.badge", render: badgeComponent },
    { ...reactSlot, url: "/ui/8.js", componentId: "ui.icon", render: iconComponent },
    { ...reactSlot, url: "/ui/9.js", componentId: "ui.choice-menu", render: choiceMenuComponent },
  ]);
}

async function renderHome(slots: ReturnType<typeof loadSlots>): Promise<HTMLElement> {
  let rendered: HTMLElement | undefined;
  await SharedReact.act(async () => {
    rendered = await slots.renderPage("home", OPS, invoke, new AbortController().signal);
  });
  assert.ok(rendered);
  return rendered;
}

const reactSlot = { slot: "component", version: "1.0.0", framework: "react" } as const;

void test("renders two instances of the same UI component with distinct bound data", async () => {
  const rendered = await renderHome(makeSlots());
  assert.equal(rendered.querySelectorAll("[data-component-id='ui.search']").length, 2);
  const entitySearch = rendered.querySelector<HTMLElement>("[data-instance-id='search-entities']");
  const glossarySearch = rendered.querySelector<HTMLElement>("[data-instance-id='search-glossary']");
  assert.ok(entitySearch && glossarySearch);
  assert.match(entitySearch.textContent, /Kernel Core/);
  assert.doesNotMatch(entitySearch.textContent, /Provenance/);
  const glossaryLink = glossarySearch.querySelector<HTMLAnchorElement>(".ui-search-results a");
  assert.match(glossaryLink?.textContent ?? "", /^Provenance/);
  assert.ok(glossaryLink);
  assert.match(glossaryLink.className, /text-secondary/);
  assert.match(glossaryLink.className, /hover:bg-\[var\(--surface-hover\)\]/);
  assert.doesNotMatch(glossaryLink.className, /bg-\[var\(--surface-active\)\]/);
  const glossaryInput = glossarySearch.querySelector<HTMLInputElement>("input[data-testid='top-search']");
  assert.ok(glossaryInput);
  document.body.appendChild(glossarySearch);
  glossaryInput.focus();
  await SharedReact.act(() => {
    glossaryInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  assert.match(glossaryLink.className, /bg-\[var\(--surface-active\)\]/);
  assert.equal(glossaryLink.getAttribute("aria-current"), "true");
  glossarySearch.remove();
  assert.match(glossarySearch.textContent, /Verifiable origin/);
  assert.doesNotMatch(glossarySearch.textContent, /Kernel Core/);
  assert.ok(glossarySearch.querySelector("[data-search-group='glossary'] > p"));
  assert.equal(rendered.querySelectorAll(".ui-space-switcher").length, 2);
  assert.equal(rendered.querySelectorAll("[role='tab']").length, 2);
  assert.ok(rendered.querySelector("[data-instance-id='main-tabs'] [role='tablist']"));
});

void test("provenance-badge shows commit, date, tooltip, and honest unknown values", async () => {
  const rendered = await renderHome(makeSlots());
  const verified = rendered.querySelector<HTMLElement>("[data-instance-id='badge-verified'] .ui-provenance-badge");
  const unknown = rendered.querySelector<HTMLElement>("[data-instance-id='badge-unknown'] .ui-provenance-badge");
  const parts = rendered.querySelector<HTMLElement>("[data-instance-id='badge-parts'] .ui-provenance-badge");
  assert.ok(verified && unknown && parts);
  assert.equal(verified.dataset.testid, "provenance-chip");
  assert.equal(verified.querySelectorAll(".ui-badge").length, 0);
  assert.equal(verified.querySelectorAll("[aria-hidden='true']").length, 2);
  assert.equal(verified.dataset.freshness, "recorded");
  assert.equal(verified.dataset.verifiedAt, "2026-12-20T00:00:00Z");
  assert.match(verified.textContent, /53e09a87732d/);
  assert.doesNotMatch(verified.textContent, /2026-12-20T00:00:00Z/);
  assert.match(verified.textContent, /2026/);
  const trigger = verified.querySelector<HTMLButtonElement>(".ui-glossary-term");
  const tooltip = verified.querySelector<HTMLElement>("[role='tooltip']");
  assert.ok(trigger && tooltip);
  assert.equal(tooltip.hidden, true);
  await SharedReact.act(() => {
    trigger.click();
  });
  assert.equal(tooltip.hidden, false);
  assert.match(tooltip.textContent, /Verifiable origin/);
  await SharedReact.act(() => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(tooltip.hidden, true);
  assert.equal(unknown.dataset.freshness, "unknown");
  assert.equal(unknown.textContent.split("unknown").length - 1, 3);
  assert.equal(unknown.querySelectorAll("[aria-hidden='true']").length, 2);
  assert.equal(parts.querySelector("a")?.getAttribute("href"), "#source");
  assert.equal(parts.querySelectorAll("[aria-hidden='true']").length, 1);
  assert.match(parts.textContent, /Read from/);
  assert.match(parts.textContent, /src\/db\/schema\.sql:12/);
});

async function fetchSearchAsset(port: number): Promise<{ readonly code: string; readonly home: GraphRow | undefined }> {
  const base = `http://127.0.0.1:${String(port)}`;
  const list = z
    .array(
      z.object({
        slot: z.string(),
        url: z.string().optional(),
        componentId: z.string().optional(),
        pageId: z.string().optional(),
        page: graphRow.optional(),
      }),
    )
    .parse(await (await fetch(`${base}/api/ui`)).json());
  const search = list.find((item) => item.componentId === "ui.search");
  assert.ok(search?.slot === "component" && search.url);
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
  const rendered = await renderHome(makeSlots(altSearch, "dom"));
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
      slot: "page",
      version: "1.0.0",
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
    { ...reactSlot, url: "/ui/1.js", componentId: "ui.search", render: searchComponent },
    { ...reactSlot, url: "/ui/2.js", componentId: "ui.provenance-badge", render: provenanceBadge },
    { ...reactSlot, url: "/ui/3.js", componentId: "ui.badge", render: badgeComponent },
  ]);
  let rendered: HTMLElement | undefined;
  await SharedReact.act(async () => {
    rendered = await slots.renderPage("mixed", OPS, invoke, new AbortController().signal);
  });
  assert.ok(rendered);
  assert.equal(rendered.querySelectorAll("[role='alert']").length, 2);
  assert.match(rendered.querySelector("[data-instance-id='ok']")?.textContent ?? "", /Source: adr/);
});
