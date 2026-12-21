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
import FileCard from "../plugins/ui/file-card/src/browser.tsx";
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
  "ui.file-card": FileCard,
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
  ...[
    "statement.page",
    "statement.dependents",
    "statement.get",
    "file.get",
    "source.excerpt",
    "open-question.list",
    "adr.list",
  ].map((name) => ({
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
function respond(name: string, input: unknown, data: ReturnType<typeof row>[]): Promise<unknown> {
  if (name === "file.get") return Promise.resolve({ entity: { title: "Authorized file" } });
  if (name === "source.excerpt")
    return Promise.resolve({
      path: source.evidence.path,
      lines: [1, 63],
      content: "import fixture\nregister fixture",
      commitSha: "ccc39c917",
      digest: "digest",
    });
  if (name === "statement.get")
    return Promise.resolve(data.find(({ entity }) => entity.id === (input as { id: string }).id));
  if (name === "adr.list") return Promise.resolve({ items: [{ id: "adr-from-graph", title: "Plugin registration" }] });
  if (name === "open-question.list") return Promise.resolve({ items: [] });
  const items = name === "statement.dependents" ? data.slice(2) : data;
  return Promise.resolve({ items: items.map((item) => ({ ...item, outgoing: [] })) });
}
function setup() {
  const calls: [string, unknown][] = [];
  const data = [
    row("register", "Kernel registers plugins via Cordis", [source, restricted]),
    row("why", "Why Cordis?", [], { availability: "missing", support: "unknown", acceptance: "proposed" }),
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
      return respond(name, input, data);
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
  try {
    await act(() => {
      root.append(mountReactComponent(Home, context));
    });
    assert.deepEqual(calls, [
      ["open-question.list", { where: { status: "open" }, limit: 10 }],
      ["adr.list", {}],
      ["statement.page", { page: "home", includeRelations: false }],
    ]);
    assert.equal(root.querySelector('a[href$="adr-from-graph"]')?.textContent, "Plugin registration");
    assert.match(button(root, "Why Cordis?").textContent, /Proposed.*Stale.*No evidence/);
    const trigger = button(root, "Kernel registers");
    await act(() => {
      trigger.click();
    });
    verifyStatementDetails();
    await verifySource(calls);
    await click(dialog(), "Back to text");
    assert.equal(document.activeElement, trigger);
    await verifyGapAndPolicy(root);
  } finally {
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
  assert.match(root.textContent, /Cordis import policy/);
});
