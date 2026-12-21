import assert from "node:assert/strict";
import { test } from "node:test";
import { deferred, flush, mountSystemPage, REPLIES, type Call } from "./system-pages.fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

const findBtn = (root: ParentNode, label: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === label);

function setSearchValue(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

function makeMediaStub(desktop: boolean) {
  const prev = window.matchMedia;
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes("901px") ? desktop : false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
  return () => {
    window.matchMedia = prev;
  };
}

void test("header theme toggle and personal settings stay synchronized", async () => {
  delete document.documentElement.dataset.theme;
  localStorage.removeItem("madarch.color-theme");
  const restoreMedia = makeMediaStub(true);
  location.hash = "#settings?tab=personal";
  const view = await mountSystemPage("view.settings", ["settings"], "en", { withShell: true });
  try {
    assert.equal(findBtn(view.host, "Light")?.getAttribute("aria-pressed"), "true");
    assert.equal(findBtn(view.host, "Dark")?.getAttribute("aria-pressed"), "false");
    const toggle = view.host.querySelector<HTMLButtonElement>('[data-testid="theme-toggle"]');
    assert.ok(toggle);
    await SharedReact.act(() => {
      toggle.click();
    });
    assert.equal(document.documentElement.dataset.theme, "dark");
    assert.equal(localStorage.getItem("madarch.color-theme"), "dark");
    assert.equal(findBtn(view.host, "Dark")?.getAttribute("aria-pressed"), "true");
    assert.equal(findBtn(view.host, "Light")?.getAttribute("aria-pressed"), "false");
    await SharedReact.act(() => {
      findBtn(view.host, "Light")?.click();
    });
    assert.equal(document.documentElement.dataset.theme, "light");
    assert.equal(localStorage.getItem("madarch.color-theme"), "light");
    assert.equal(findBtn(view.host, "Light")?.getAttribute("aria-pressed"), "true");
  } finally {
    location.hash = "";
    delete document.documentElement.dataset.theme;
    localStorage.removeItem("madarch.color-theme");
    restoreMedia();
    await view.stop();
  }
});

void test("glossary paginates past 500 terms, shows total 501, and searches term 501", async () => {
  const allTerms = Array.from({ length: 501 }, (_, i) => ({
    id: `t-${String(i + 1).padStart(3, "0")}`,
    identifier: `T-${String(i + 1).padStart(3, "0")}`,
    name: i === 500 ? "Zeta501UniqueTerm" : `Term ${String(i + 1)}`,
    definition: `Definition ${String(i + 1)}`,
    status: "active",
  }));
  const calls: Call[] = [];
  const invoke = (name: string, input: unknown) => {
    if (name !== "glossary-term.list") return Promise.resolve(REPLIES[name] ?? {});
    const req = (input ?? {}) as { offset?: number; limit?: number };
    const offset = req.offset ?? 0;
    const limit = Math.min(req.limit ?? 100, 500);
    return Promise.resolve({ items: allTerms.slice(offset, offset + limit), total: allTerms.length });
  };
  const view = await mountSystemPage("view.glossary", ["glossary"], "en", { calls, invoke, inputAsOnInput: true });
  try {
    const offsets = calls
      .filter((c) => c.op === "glossary-term.list")
      .map((c) => (c.input as { offset: number }).offset);
    assert.deepEqual(offsets, [0, 500]);
    assert.ok(view.host.textContent.includes("501"));
    const search = view.host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(search);
    await SharedReact.act(() => {
      setSearchValue(search, "Zeta501UniqueTerm");
    });
    assert.ok(view.host.textContent.includes("Zeta501UniqueTerm"));
    assert.equal(view.host.textContent.includes("Term 1"), false);
  } finally {
    await view.stop();
  }
});

const RACE_TERMS = [
  { id: "a", identifier: "T-A", name: "Term Alpha", definition: "A", status: "active" },
  { id: "b", identifier: "T-B", name: "Term Beta", definition: "B", status: "active" },
  { id: "c", identifier: "T-C", name: "Term Gamma", definition: "C", status: "active" },
  { id: "d", identifier: "T-D", name: "Term Delta", definition: "D", status: "active" },
];
type PendingMap = Map<string, ReturnType<typeof deferred<unknown>>[]>;

async function resolveNext(pending: PendingMap, id: string, idx: number, value: unknown): Promise<void> {
  await SharedReact.act(async () => {
    pending.get(id)?.[idx]?.resolve(value);
    await Promise.resolve();
  });
  await flush();
}

async function runRaceChecks(host: Element, pending: PendingMap): Promise<void> {
  await SharedReact.act(() => {
    [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Term Alpha"))?.click();
  });
  assert.ok(document.body.textContent.includes("Loading relations…"));
  await resolveNext(pending, "a", 0, {
    outgoing: [
      { id: "e1", relationType: "relatesTo", toId: "b" },
      { id: "e2", relationType: "relatesTo", toId: "c" },
    ],
    incoming: [],
  });
  assert.ok(findBtn(document.body, "Term Gamma"));
  await SharedReact.act(() => {
    findBtn(document.body, "Term Beta")?.click();
  });
  assert.ok(
    document.body.textContent.includes("Term Beta") && document.body.textContent.includes("Loading relations…"),
  );
  assert.equal(findBtn(document.body, "Term Gamma"), undefined);
  await SharedReact.act(() => {
    findBtn(document.body, "Back")?.click();
  });
  assert.ok(document.body.textContent.includes("Loading relations…"));
  await resolveNext(pending, "b", 0, { outgoing: [{ id: "e3", relationType: "relatesTo", toId: "d" }], incoming: [] });
  assert.ok(document.body.textContent.includes("Loading relations…"));
  assert.equal(findBtn(document.body, "Term Delta"), undefined);
  await resolveNext(pending, "a", 1, { outgoing: [{ id: "e4", relationType: "relatesTo", toId: "b" }], incoming: [] });
  assert.ok(findBtn(document.body, "Term Beta"));
  assert.equal(document.body.textContent.includes("Loading relations…"), false);
}

void test("glossary detail drawer hides stale links and drops late responses on jump A -> B", async () => {
  const pending: PendingMap = new Map();
  const invoke = (name: string, input: unknown) => {
    if (name === "glossary-term.list") return Promise.resolve({ items: RACE_TERMS, total: RACE_TERMS.length });
    if (name !== "glossary-term.get") return Promise.resolve(REPLIES[name] ?? {});
    const d = deferred<unknown>();
    const id = (input as { id: string }).id;
    pending.set(id, [...(pending.get(id) ?? []), d]);
    return d.promise;
  };
  const view = await mountSystemPage("view.glossary", ["glossary"], "en", { invoke });
  try {
    await runRaceChecks(view.host, pending);
  } finally {
    await view.stop();
  }
});

void test("catalog shows selected area and entry on desktop and keeps areas collapsed on mobile", async () => {
  const restoreDesktop = makeMediaStub(true);
  const desktop = await mountSystemPage("view.catalog", ["catalog"], "en");
  try {
    assert.equal(findBtn(desktop.host, "Requirements1")?.getAttribute("aria-pressed"), "true");
    assert.ok(desktop.host.querySelector('a[href="#glossary"]'));
    assert.equal(desktop.host.querySelectorAll("[aria-expanded='false']").length, 1);
    const areaBtn = [...desktop.host.querySelectorAll("button")].find((b) => b.textContent.startsWith("All areas"));
    assert.ok(areaBtn);
    await SharedReact.act(() => {
      areaBtn.click();
    });
    assert.equal(areaBtn.getAttribute("aria-pressed"), "true");
    assert.ok(desktop.host.querySelector("[aria-expanded='true']"));
  } finally {
    restoreDesktop();
    await desktop.stop();
  }
  const restoreMobile = makeMediaStub(false);
  const mobile = await mountSystemPage("view.catalog", ["catalog"], "en");
  try {
    const allAreas = [...mobile.host.querySelectorAll("button[aria-pressed]")].find((b) =>
      b.textContent.startsWith("All areas"),
    );
    assert.equal(allAreas?.getAttribute("aria-pressed"), "true");
    const disclosures = [...mobile.host.querySelectorAll("[aria-expanded]")].filter((el) =>
      el.className.includes("min-h-[52px]"),
    );
    assert.ok(disclosures.length > 0 && disclosures.every((el) => el.getAttribute("aria-expanded") === "false"));
  } finally {
    restoreMobile();
    await mobile.stop();
  }
});
