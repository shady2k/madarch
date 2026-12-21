import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import Home from "../plugins/view/home/src/browser.tsx";
import { setup, source } from "./statement-ui-fixture.ts";
import { ObjectStatements } from "../plugins/view/object-page/src/statements.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
    assert.deepEqual(calls, [
      ["adr.list", { limit: 10 }],
      ["open-question.list", { where: { status: "open" }, limit: 10 }],
      ["statement.page", { page: "home", includeRelations: false }],
    ]);
    assert.equal(root.querySelector('a[href$="adr-from-graph"]')?.textContent, "Plugin registration");
    assert.equal(root.querySelector('[role="tab"][href="#page/home?tab=changes"]')?.textContent, "What changed");
    assert.equal(root.querySelector('[role="tab"][href="#page/home?tab=work"]')?.textContent, "Work");
    assert.match(button(root, "Why Cordis?").textContent, /Proposed.*Stale.*No evidence/);
    const trigger = button(root, "How plugins are connected");
    await act(() => {
      trigger.click();
    });
    assert.deepEqual(calls.at(-1), ["statement.get", { id: "register" }]);
    verifyStatementDetails();
    await verifySource(calls);
    await click(dialog(), "Back to text");
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(button(root, "How plugins are connected"), trigger);
    assert.equal(document.activeElement, trigger);
    await verifyGapAndPolicy(root);
    assert.ok(calls.every(([, input]) => !JSON.stringify(input).includes("hidden-id")));
  } finally {
    history.replaceState(null, "", previous);
    root.remove();
  }
});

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
    ["Acceptance", "Source availability", "Meaning check", "Freshness"],
  );
  assert.match(dialog().textContent, /Stale — Source changed/);
  assert.match(dialog().textContent, /applies to the recorded source revision/);
  assert.match(dialog().textContent, /Access to this source is restricted/);
  assert.doesNotMatch(document.body.innerHTML, /hidden-id|hidden-path/);
}

async function verifyGapAndPolicy(root: HTMLElement) {
  await click(root, "Why Cordis?");
  assert.match(dialog().textContent, /Missing.*Unknown/);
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
    assert.deepEqual(
      sections.map((section) => section.querySelector("h3")?.textContent),
      ["Обзор", "Архитектура", "Хранение данных"],
    );
    assert.equal(sections[0]?.querySelector("sup")?.textContent, "[1]");
    assert.doesNotMatch(root.textContent, /overview|storage/);
  } finally {
    root.remove();
    installLocalization(prior);
    document.documentElement.lang = language;
    if (preference === null) localStorage.removeItem("madarch.language");
    else localStorage.setItem("madarch.language", preference);
  }
});
