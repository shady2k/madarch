import "./dom.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { test } from "node:test";
import { record, type UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import Home from "../plugins/view/home/src/browser.tsx";
import { setup as baseSetup } from "../test-support/statement-ui-fixture.ts";
import { source } from "./statement-ui-fixture.ts";
import { ObjectStatements } from "../plugins/view/object-page/src/statements.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setup() {
  const { context, calls } = baseSetup();
  const tabs = createComponentLookup(new Map([["ui.tabs", { render: Tabs, framework: "react" }]]));
  const milestone = { id: "milestone-legacy", name: "Existing milestone", updatedAt: "2026-12-21" };
  const invoke: UiComponentContext["invoke"] = async (name, input, signal) => {
    if (name === "milestone.list") {
      calls.push([name, input]);
      return { items: record(input)?.where ? [] : [milestone] };
    }
    const result = await context.invoke(name, input, signal);
    return name === "statement.page" ? withHomeSections(result) : result;
  };
  const component: UiComponentContext["component"] = (id) => (id === "ui.tabs" ? tabs(id) : context.component(id));
  const operations = [...context.operations, { name: "milestone.list", owner: "milestone", description: "" }];
  return { context: { ...context, invoke, component, operations, props: PRODUCT_MANAGEMENT_PRESET.views.home }, calls };
}

function withHomeSections(result: unknown) {
  const items = record(result)?.items;
  if (!Array.isArray(items)) return result;
  const [register, why, gate] = (items as unknown[]).map((row) => record(record(row)?.entity));
  if (!register || !why || !gate) return result;
  return {
    items: [
      { entity: { ...register, name: "kernel-cordis-registration", section: "architecture" } },
      { entity: { ...why, section: "overview" } },
      { entity: { ...gate, section: "storage" } },
      { entity: { ...register, id: "intro", section: "overview", text: "Project introduction" } },
    ],
  };
}

function button(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((node) => node.textContent.includes(label));
  assert.ok(found, label);
  return found;
}
const act = (run: () => void) =>
  SharedReact.act(() => {
    run();
  });
const click = (root: ParentNode, label: string) =>
  act(() => {
    button(root, label).click();
  });
const dialog = () => {
  const element = document.querySelector('[role="dialog"]');
  assert.ok(element);
  return element;
};

void test("home opens graph statements, separates statuses and never reads a redacted source", async () => {
  const { context, calls } = setup();
  const root = document.createElement("main");
  document.body.append(root);
  const previous = location.href;
  history.replaceState(null, "", "#page/home");
  try {
    await act(() => {
      root.append(mountReactComponent(Home, context));
    });
    const tabsEl = root.querySelector(".ui-tabs");
    const h1El = root.querySelector("h1");
    assert.ok(tabsEl && h1El && tabsEl.compareDocumentPosition(h1El) & Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(root.querySelector('a[href$="adr-from-graph"]')?.textContent, "Plugin registration");
    await verifyHomeTabs(root, calls);
    assert.doesNotMatch(button(root, "Why Cordis?").textContent, /Proposed|Stale|No evidence|Предложено|Нет основания/);
    assert.match(button(root, "Why Cordis?").textContent, /\[1\]/);
    assert.doesNotMatch(root.textContent, /How plugins are connected/);
    const trigger = button(root, "Kernel registers plugins via Cordis");
    await act(() => {
      trigger.click();
    });
    assert.deepEqual(calls.at(-1), ["statement.get", { id: "register" }]);
    verifyStatementDetails();
    await verifySource(calls);
    await Promise.all([
      once(trigger, "focus", { signal: AbortSignal.timeout(1_000) }),
      click(dialog(), "Back to text"),
    ]);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(button(root, "Kernel registers plugins via Cordis"), trigger);
    assert.equal(document.activeElement, trigger);
    await verifyGapAndPolicy(root);
    assert.ok(calls.every(([, input]) => !JSON.stringify(input).includes("hidden-id")));
  } finally {
    history.replaceState(null, "", previous);
    root.remove();
  }
});

async function verifyHomeTabs(root: HTMLElement, calls: [string, unknown][]) {
  assert.deepEqual(
    calls.filter(([name]) => name === "milestone.list"),
    [
      ["milestone.list", { where: { status: "active" }, limit: 1 }],
      ["milestone.list", { limit: 1 }],
    ],
  );
  const before = calls.length;
  for (const id of ["changes", "work", "map"]) {
    const tab = root.querySelector<HTMLElement>(`[data-tab-id="${id}"]`);
    assert.ok(tab);
    await act(() => {
      tab.click();
    });
    assert.equal(tab.getAttribute("aria-selected"), "true");
    assert.equal(location.hash, "#page/home?tab=" + id);
    const panel = root.querySelector('[role="tabpanel"]');
    assert.ok(panel && panel.querySelector('a[href$="milestone-legacy"]'));
    if (id !== "map") {
      assert.equal(panel.querySelectorAll("section.home-reading-group").length, 1);
      assert.equal(panel.querySelector('a[href$="adr-from-graph"]'), null);
      assert.equal(panel.querySelector(".statement-section"), null);
    }
  }
  assert.equal(calls.length, before);
}

async function verifySource(calls: [string, unknown][]) {
  const trigger = button(dialog(), "composition.ts");
  await act(() => {
    trigger.click();
  });
  assert.deepEqual(
    calls.find(([name]) => name === "source.excerpt"),
    [
      "source.excerpt",
      {
        path: source.evidence.path,
        commitSha: "ccc39c917",
        statementId: "register",
        sourceId: "file-1",
        lines: [1, 63, 90, 91, 92, 93, 94, 95, 96],
      },
    ],
  );
  assert.match(dialog().textContent, /63 {2}register fixture/);
  assert.match(dialog().textContent, /ccc39c917/);
  assert.match(dialog().textContent, /Checked at2026-12-20T00:00:00Z/);
  assert.match(dialog().querySelector("a")?.getAttribute("href") ?? "", /file-1$/);
  await act(() => {
    button(dialog(), "← Back").click();
  });
  assert.equal(document.activeElement, trigger);
}
function verifyStatementDetails() {
  assert.deepEqual(
    [...dialog().querySelectorAll("dt")].slice(0, 4).map((el) => el.textContent),
    ["Acceptance", "Source availability", "Support", "Freshness"],
  );
  assert.match(dialog().textContent, /Stale — Source changed/);
  assert.match(dialog().textContent, /applies to the recorded source revision/);
  assert.match(dialog().textContent, /Access to this source is restricted/);
  assert.doesNotMatch(document.body.innerHTML, /hidden-id|hidden-path/);
}

async function verifyGapAndPolicy(root: HTMLElement) {
  await click(root, "Why Cordis?");
  assert.match(dialog().textContent, /Proposed.*Missing.*Unknown|Missing.*Unknown/);
  assert.match(dialog().textContent, /Proposed/);
  await click(dialog(), "Back to text");
  await click(root, "Cordis import policy");
  await click(dialog(), "gates/policy.ts");
  assert.match(dialog().textContent, /Start line41/);
  await click(dialog(), "Back to text");
}

void test("object page asks for its own statements and reverse dependencies", async () => {
  const { context, calls } = setup();
  const root = document.createElement("main");
  const Object = ({ context: ctx }: { context: UiComponentContext }) =>
    ObjectStatements({ context: ctx, id: "file-1", revision: 0 });
  await act(() => {
    root.append(mountReactComponent(Object, context));
  });
  assert.deepEqual(calls, [
    ["statement.page", { page: "file-1", includeRelations: false }],
    ["statement.dependents", { sourceId: "file-1", includeRelations: false }],
  ]);
  assert.match(root.textContent, /Where this is used/);
  assert.match(root.textContent, /Cordis import policy/);
});

void test("the Russian project map localizes section headings and keeps the overview citation first", async () => {
  const prior = localization();
  const preference = localStorage.getItem("madarch.language");
  const language = document.documentElement.lang;
  const root = document.createElement("main");
  document.body.append(root);
  try {
    localStorage.setItem("madarch.language", "ru");
    await bootLocalization({});
    await act(() => {
      root.append(mountReactComponent(Home, setup().context));
    });
    const sections = [...root.querySelectorAll(".statement-section")];
    assert.ok(sections[0]);
    assert.equal(sections[0].querySelector("h3"), null);
    assert.equal(sections[0].querySelector("sup")?.textContent, "[1]");
    assert.deepEqual(
      sections.slice(1).map((s) => s.querySelector("h3")?.textContent),
      ["Архитектура", "Хранение данных"],
    );
    assert.deepEqual(
      [...root.querySelectorAll("section.home-reading-group h3")].map((e) => e.textContent),
      ["Решения", "Открытые вопросы", "Работа", "Файлы"],
    );
    assert.doesNotMatch(root.textContent, /overview|storage|Обзор/);
  } finally {
    root.remove();
    installLocalization(prior);
    document.documentElement.lang = language;
    if (preference === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", preference);
  }
});
