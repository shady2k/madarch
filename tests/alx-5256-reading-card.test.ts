import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { hashHref } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import ObjectPageView from "../plugins/view/object-page/src/browser.tsx";
import { resolveTokens } from "../plugins/view/object-page/src/inline-links-resolve.ts";
import { AddRelationForm } from "../plugins/view/object-page/src/relation-add-form.tsx";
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
  assert.equal(lead.querySelector('a[href="#collection/rule.list/rule-3"]')?.textContent, "RULE-0003");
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
  assert.equal(back?.getAttribute("href"), "#glossary?view=board");
}

void test("reading-first card promotes summary with links via single graph.read, localizes fields, and toggles relation form", () =>
  withRuLocale(async () => {
    const calls: string[] = [];
    const [host, prevHash] = [document.createElement("main"), location.hash];
    document.body.append(host);
    try {
      history.replaceState(
        null,
        "",
        `${hashHref("collection", "glossary-term.list", CARD_ENTITY.id)}?return=%23glossary%3Fview%3Dboard`,
      );
      const ctx = makeCardCtx(["collection", "glossary-term.list", CARD_ENTITY.id], (op) => {
        calls.push(op);
        return undefined;
      });
      await SharedReact.act(async () => {
        host.append(mountReactComponent(ObjectPageView, ctx));
        await new Promise((r) => setTimeout(r, 30));
      });
      assertReadLayout(host);
      assert.equal(calls.filter((c) => c === "graph.read").length, 1);
      assert.equal(calls.filter((c) => c === "graph.search" || c === "graph.show").length, 0);
      assert.equal(host.querySelector("input[type=search]"), null);
      const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Добавить связь");
      assert.ok(addBtn);
      await SharedReact.act(async () => {
        addBtn.click();
        await new Promise((r) => setTimeout(r, 20));
      });
      assert.ok(host.querySelector("input[type=search]"));
      const manual = [...host.querySelectorAll("details")].find((d) => d.textContent.includes("Указать ID вручную"));
      assert.ok(manual && !manual.hasAttribute("open"));
    } finally {
      history.replaceState(null, "", prevHash);
      host.remove();
    }
  }));

void test("resolveTokens uses 1 graph.read for 20 tokens, requires unique declared keys, and rejects partial coverage", async () => {
  const sig = new AbortController().signal;
  const counts = { read: 0, search: 0, show: 0 };
  const items = [
    { kind: "node", value: { id: "r-ok", entityType: "rule", version: 1, identifier: "REQ-1", statement: "Ok" } },
    { kind: "node", value: { id: "r-dup-1", entityType: "rule", version: 1, identifier: "DUP-1", statement: "A" } },
    { kind: "node", value: { id: "r-dup-2", entityType: "rule", version: 1, identifier: "DUP-1", statement: "B" } },
    {
      kind: "node",
      value: {
        id: "r-body",
        entityType: "rule",
        version: 1,
        identifier: "OTHER-9",
        statement: "Body",
        rationale: "BODY-1",
      },
    },
  ];
  const ctx = makeCardCtx(["collection", "glossary-term.list", "gt-x"], (op) => {
    if (op === "graph.read") return (counts.read++, Promise.resolve({ items }));
    if (op === "graph.search") counts.search++;
    if (op === "graph.show") counts.show++;
    return undefined;
  });
  const tokens = ["REQ-1", "DUP-1", "BODY-1", ...Array.from({ length: 17 }, (_, i) => `MISS-${String(i)}`)];
  const links = await resolveTokens(ctx, tokens, "gt-x", sig);
  assert.deepEqual(counts, { read: 1, search: 0, show: 0 });
  assert.equal(links.get("REQ-1")?.href, "#collection/rule.list/r-ok");
  assert.equal(links.get("DUP-1"), undefined);
  assert.equal(links.get("BODY-1"), undefined);
  const partialCtx = makeCardCtx(["collection", "glossary-term.list", "gt-x"], (op) =>
    op === "graph.read" ? Promise.resolve({ items, cursor: "more" }) : undefined,
  );
  assert.equal((await resolveTokens(partialCtx, ["REQ-1"], "gt-x", sig)).size, 0);
});

const HUNDRED_FIVE = Array.from({ length: 105 }, (_, i) => ({
  id: `gt-${String(i).padStart(3, "0")}`,
  name: i === 104 ? "Стопятый термин" : `Термин ${String(i)}`,
}));

function makePickerCtx(withSearch: boolean, seen: [string, unknown][]) {
  const extra = withSearch ? [{ name: "glossary-term.search", owner: "glossary-term", description: "Search" }] : [];
  return makeCardCtx(
    ["collection", "glossary-term.list", "gt-000"],
    (op, input) => {
      seen.push([op, input]);
      const req = (input ?? {}) as { query?: string; offset?: number; limit?: number };
      if (op === "glossary-term.list") {
        const [off, lim] = [req.offset ?? 0, req.limit ?? 100];
        return Promise.resolve({ items: HUNDRED_FIVE.slice(off, off + lim), total: HUNDRED_FIVE.length });
      }
      if (op === "glossary-term.search") {
        const hit = HUNDRED_FIVE.filter((x) => x.name.toLowerCase().includes((req.query ?? "").toLowerCase()));
        return Promise.resolve({ items: hit, total: hit.length });
      }
      return undefined;
    },
    extra,
  );
}

async function typeAndOpenMenu(host: HTMLElement, text: string) {
  const input = host.querySelector<HTMLInputElement>("input[type=search]");
  assert.ok(input);
  await SharedReact.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 30));
  });
  await SharedReact.act(async () => {
    const btn = host.querySelectorAll("fieldset button[aria-haspopup='menu']")[3];
    assert.ok(btn, "expected target menu button");
    btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    await new Promise((r) => setTimeout(r, 20));
  });
}

async function exercisePicker(withSearch: boolean) {
  const [seen, host] = [[] as [string, unknown][], document.createElement("div")];
  document.body.append(host);
  try {
    const schema = { fields: [], relationsOut: ["relatesTo"], relationsIn: [] };
    await SharedReact.act(async () => {
      host.append(
        mountReactComponent(
          ({ context: c }) =>
            SharedReact.createElement(AddRelationForm, {
              context: c,
              prefix: "glossary-term",
              entityId: "gt-000",
              schema,
              onLinked: () => {},
            }),
          makePickerCtx(withSearch, seen),
        ),
      );
      await new Promise((r) => setTimeout(r, 20));
    });
    await typeAndOpenMenu(host, "Стопятый");
    assert.ok(document.body.textContent.includes("Стопятый термин"));
    assert.equal(
      seen.some(([op]) => op === "glossary-term.search"),
      withSearch,
    );
  } finally {
    host.remove();
  }
}

void test("relation picker searches beyond first 100 items via .search and paginated .list fallback", () =>
  withRuLocale(async () => {
    await exercisePicker(true);
    await exercisePicker(false);
  }));

void test("returnHref validates router contract and registered collections", () => {
  const [ctx, prevHash] = [makeCardCtx(["collection", "glossary-term.list", "gt-1"]), location.hash];
  const cases: readonly (readonly [string, string])[] = [
    [
      "#collection/glossary-term.list/gt-1?return=%23glossary%3Fview%3Dboard%26facet.status%3Dactive",
      "#glossary?view=board&facet.status=active",
    ],
    ["#collection/glossary-term.list/gt-1?return=%23collection%2Frule.list", "#collection/rule.list"],
    ["#collection/glossary-term.list/gt-1?return=%23page%2Fglossary", "#page/glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23collection%2Fmissing.list", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23collection%2Frule.list%2Fa%2Fb", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23collection%2F", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23collection%2Frule.list%252Fx", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23page%2Fmissing", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23%2F%2Fevil", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=https%3A%2F%2Fevil.test", "#glossary"],
    ["#collection/glossary-term.list/gt-1?return=%23collection%2F%E0%A4%A", "#glossary"],
    ["#collection/glossary-term.list/gt-1", "#glossary"],
  ];
  try {
    for (const [hash, expected] of cases) {
      history.replaceState(null, "", hash);
      assert.equal(returnHref(ctx, "glossary-term.list"), expected, hash);
    }
  } finally {
    history.replaceState(null, "", prevHash);
  }
});
