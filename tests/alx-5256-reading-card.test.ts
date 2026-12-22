import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { hashHref, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { UiRuntimeContext } from "../plugins/interface/web/src/react-registry.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { OpenPageTabs } from "../plugins/ui/shell/src/page-tabs.tsx";
import ObjectPageView from "../plugins/view/object-page/src/browser.tsx";
import { returnHref } from "../plugins/view/object-page/src/return-href.ts";
import { CARD_ENTITY, makeCardCtx } from "../test-support/reading-card-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function withRuLocale(run: () => Promise<void>) {
  const [prevLang, prevRt, prevStored] = [
    document.documentElement.lang,
    localization(),
    localStorage.getItem("madarch.language"),
  ];
  localStorage.setItem("madarch.language", "ru");
  try {
    await bootLocalization({});
    await run();
  } finally {
    installLocalization(prevRt);
    document.documentElement.lang = prevLang;
    if (prevStored === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", prevStored);
  }
}

function assertReadLayout(host: HTMLElement) {
  const lead = host.querySelector(".page-header-lead");
  assert.ok(lead);
  assert.ok(lead.textContent.includes("Минимальное ядро"));
  assert.equal(lead.querySelector('a[href="#collection/adr.list/adr-3"]')?.textContent, "ADR-0003");
  assert.equal(lead.querySelector('a[href="#collection/directory.list/dir-kernel"]')?.textContent, "packages/kernel");
  assert.equal(lead.querySelectorAll("a").length, 2);
  const details = [...host.querySelectorAll("details")].find((d) => d.textContent.includes("Сведения о записи"));
  assert.ok(details && !details.hasAttribute("open") && details.querySelector("dl[data-testid=object-system-fields]"));
  const dts = [...host.querySelectorAll("dl:not([data-testid=object-system-fields]) dt")].map((el) => el.textContent);
  assert.deepEqual(dts, ["Синонимы", "Контекст", "Не путать с", "Ключ"]);
  assert.equal(host.textContent.includes("Нет связей"), false);
  assert.deepEqual(
    [...host.querySelectorAll("[role=tab]")].map((el) => el.textContent),
    ["Обзор", "О типе"],
  );
  const back = [...host.querySelectorAll("a")].find((a) => a.textContent === "К списку");
  assert.equal(back?.getAttribute("href"), "#glossary?view=list");
}

async function assertRelationToggle(host: HTMLElement) {
  assert.equal(host.querySelector("input[type=search]"), null);
  const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Добавить связь");
  assert.ok(addBtn);
  await SharedReact.act(async () => {
    addBtn.click();
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.ok(host.querySelector("input[type=search]"));
  const manual = [...host.querySelectorAll("details")].find((d) => d.textContent.includes("Указать ID вручную"));
  assert.ok(manual && !manual.hasAttribute("open"));
}

void test("reading-first object card hides DB meta, promotes summary with links, localizes fields, and toggles relation form", () =>
  withRuLocale(async () => {
    const [host, prevHash] = [document.createElement("main"), location.hash];
    document.body.append(host);
    try {
      const href = `${hashHref("collection", "glossary-term.list", CARD_ENTITY.id)}?return=%23glossary%3Fview%3Dlist`;
      history.replaceState(null, "", href);
      await SharedReact.act(async () => {
        host.append(
          mountReactComponent(ObjectPageView, makeCardCtx(["collection", "glossary-term.list", CARD_ENTITY.id])),
        );
        await new Promise((r) => setTimeout(r, 20));
      });
      assertReadLayout(host);
      await assertRelationToggle(host);
    } finally {
      history.replaceState(null, "", prevHash);
      host.remove();
    }
  }));

function assertReturnCases(ctx: UiComponentContext) {
  const cases = [
    ["#collection/glossary-term.list/gt-1?return=%23glossary%3Fview%3Dlist", "#glossary?view=list"],
    ["#collection/glossary-term.list/gt-1", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=https%3A%2F%2Fevil.test", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23unknown", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23%2F%2Fevil", "#glossary"],
  ] as const;
  for (const [hash, expected] of cases) {
    history.replaceState(null, "", hash);
    assert.equal(returnHref(ctx, "glossary-term.list"), expected);
  }
}

void test("returnHref preserves safe glossary return, falls back to pageId, and OpenPageTabs avoids duplicate tabs", async () => {
  const [ctx, prevHash, host] = [
    makeCardCtx(["collection", "glossary-term.list", "gt-1"]),
    location.hash,
    document.createElement("div"),
  ];
  document.body.append(host);
  const client = __modules["react-dom/client"] as {
    createRoot(el: Element): { render(node: unknown): void; unmount(): void };
  };
  const tabsCtx = makeCardCtx(["glossary"]);
  const activePage = {
    pageId: "glossary",
    route: ["glossary"],
    page: { id: "glossary", title: "Глоссарий", route: { prefix: "glossary" }, nodes: [] },
  };
  const r = client.createRoot(host);
  try {
    assertReturnCases(ctx);
    const view = SharedReact.createElement(
      UiRuntimeContext.Provider,
      { value: tabsCtx },
      SharedReact.createElement(OpenPageTabs, { context: tabsCtx, route: ["glossary"], activePage }),
    );
    await SharedReact.act(() => {
      r.render(view);
    });
    await SharedReact.act(() => {
      r.render(view);
    });
    assert.equal(host.querySelectorAll("[role=tab]").length, 1);
  } finally {
    await SharedReact.act(() => {
      r.unmount();
    });
    history.replaceState(null, "", prevHash);
    host.remove();
  }
});
