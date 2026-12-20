import "../plugins/renderer/mermaid/src/dom-init.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import Home from "../plugins/view/home/src/browser.tsx";
import Evidence from "../plugins/ui/evidence-panel/src/browser.tsx";
import StatementLink from "../plugins/ui/statement-link/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";
import { ObjectStatements } from "../plugins/view/object-page/src/statements.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const registry: Record<string, UiReactComponent> = {
  "ui.evidence-panel": Evidence,
  "ui.statement-link": StatementLink,
  "ui.definition-list": DefinitionList,
  "ui.page-header": PageHeader,
  "ui.sheet": Sheet,
  "ui.button": Button,
  "ui.icon": Icon,
  "ui.card": Card,
};
const source = {
  relationType: "grounded-in",
  toId: "file-1",
  note: "1, 63, 90–96",
  evidence: {
    path: "packages/kernel/src/composition.ts",
    lineStart: 1,
    lineEnd: 96,
    commitSha: "ccc39c917",
  },
};
const second = { relationType: "grounded-in", toId: "file-2", evidence: { path: "gates/policy.ts", lineStart: 41 } };
const restricted = { redacted: true, status: "restricted", toId: "hidden-id", evidence: { path: "hidden-path" } };
const row = (id: string, text: string, outgoing: unknown[], extra = {}) => ({
  entity: {
    id,
    text,
    name: id,
    page: "home",
    section: "kernel",
    acceptance: "accepted",
    availability: "available",
    support: "supported",
    freshness: "stale",
    staleReason: "Source changed",
    language: "en",
    version: 1,
    author: "fixture",
    ...extra,
  },
  outgoing,
});
const operations: UiComponentContext["operations"] = [
      ...["statement.page", "statement.dependents", "file.get"].map((name) => ({
        name,
        owner: "test",
        description: name,
      })),
      {
        name: "file.list",
        owner: "file",
        description: "Files",
        collection: {
          space: "Code",
          label: "Files",
          columns: ["title"],
          detail: { operation: "file.get", inputField: "id", idField: "id", entityField: "entity" },
        },
      },
    ];
function setup() {
  const calls: [string, unknown][] = [];
  const data = [
    row("register", "Kernel registers plugins via Cordis", [source, restricted]),
    row("why", "Why Cordis?", [], { availability: "missing", support: "unknown" }),
    row("gate", "Cordis import policy", [second]),
  ];
  const context: UiComponentContext = {
    instanceId: "test",
    componentId: "view.home",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(registry).map(([id, render]) => [id, { render, framework: "react" }])),
    ),
    operations,
    invoke: (name, input) => {
      calls.push([name, input]);
      if (name === "file.get") return Promise.resolve({ entity: { title: "Authorized file" } });
      return Promise.resolve({ items: name === "statement.dependents" ? [data[2]] : data });
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
  return { context, calls };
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
const dialog = () => {
  const element = document.querySelector('[role="dialog"]');
  assert.ok(element);
  return element;
};

void test("home opens graph statements, separates statuses and never reads a redacted source", async () => {
  const { context, calls } = setup();
  const root = document.createElement("main");
  document.body.append(root);
  try {
    await act(() => {
      root.append(mountReactComponent(Home, context));
    });
    assert.deepEqual(calls[0], ["statement.page", { page: "home" }]);
    const trigger = button(root, "Kernel registers");
    await act(() => {
      trigger.focus();
      trigger.click();
    });
    assert.deepEqual(
      [...dialog().querySelectorAll("dt")].slice(0, 4).map((el) => el.textContent),
      ["Acceptance", "Source availability", "Meaning check", "Freshness"],
    );
    assert.match(dialog().textContent, /Stale — Source changed/);
    assert.match(dialog().textContent, /Access to this source is restricted/);
    assert.doesNotMatch(document.body.innerHTML, /hidden-id|hidden-path/);
    await act(() => {
      button(dialog(), "composition.ts").click();
    });
    assert.deepEqual(calls.at(-1), ["file.get", { id: "file-1" }]);
    assert.match(dialog().textContent, /1, 63, 90–96.*|ccc39c917/);
    assert.match(dialog().querySelector("a")?.getAttribute("href") ?? "", /file-1$/);
    await act(() => {
      button(dialog(), "← Back").click();
    });
    assert.match(dialog().textContent, /Kernel registers/);
    await act(() => {
      button(dialog(), "Back to text").click();
    });
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(button(root, "Kernel registers"), trigger);
    await verifyGapAndPolicy(root);
    assert.ok(calls.every(([, input]) => !JSON.stringify(input).includes("hidden-id")));
  } finally {
    root.remove();
  }
});

async function verifyGapAndPolicy(root: HTMLElement) {
    await act(() => {
      button(root, "Why Cordis?").click();
    });
    assert.match(dialog().textContent, /Missing.*Unknown/);
    await act(() => {
      button(dialog(), "Back to text").click();
    });
    await act(() => {
      button(root, "Cordis import policy").click();
    });
    await act(() => {
      button(dialog(), "gates/policy.ts").click();
    });
    assert.match(dialog().textContent, /Start line41/);
    await act(() => {
      button(dialog(), "Back to text").click();
    });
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
    ["statement.page", { page: "file-1" }],
    ["statement.dependents", { sourceId: "file-1" }],
  ]);
  assert.match(root.textContent, /Where this is used/);
  assert.match(root.textContent, /Cordis import policy/);
});
