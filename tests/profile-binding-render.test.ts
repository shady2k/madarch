import "./dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { mountReactComponent } from "../plugins/interface/web/src/react-mount.tsx";
import { PageLinks } from "../plugins/nav/sidebar/src/nav-controls.tsx";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import Glossary from "../plugins/view/glossary/src/browser.tsx";
import Home from "../plugins/view/home/src/browser.tsx";
import { ObjectStatements } from "../plugins/view/object-page/src/statements.tsx";
import { setup } from "./statement-ui-fixture.ts";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { views } = PRODUCT_MANAGEMENT_PRESET;

const ObjectPage = ({ context }: { context: UiComponentContext }) =>
  ObjectStatements({ context, id: "file-1", revision: 0 });

for (const [name, View] of [
  ["home", Home],
  ["object page", ObjectPage],
] as const) {
  for (const bindings of [views.evidencePanel, undefined]) {
    void test(`${name} renders the evidence panel with ${bindings ? "declared" : "absent"} bindings`, async () => {
      const { context } = setup();
      const received: unknown[] = [];
      const component: UiComponentContext["component"] = (id) => {
        if (id !== "ui.evidence-panel") return context.component(id);
        return (props) => {
          received.push((props as { bindings?: unknown }).bindings);
          return SharedReact.createElement("span", null, "Evidence panel");
        };
      };
      const { evidencePanel: homeEvidence, ...homeBase } = views.home;
      void homeEvidence;
      const base = name === "home" ? homeBase : {};
      const props = bindings ? { ...base, evidencePanel: bindings } : base;
      const root = document.createElement("main");
      await SharedReact.act(() => {
        root.append(mountReactComponent(View, { ...context, component, props }));
      });
      assert.match(root.textContent, /Evidence panel/);
      assert.ok(received.length > 0);
      assert.ok(received.every((value) => value === bindings));
    });
  }
}

const SidebarLinks = ({ context }: { context: UiComponentContext }) =>
  PageLinks({ context, section: "bottom", route: [], onNavigate: undefined });

void test("automation navigation depends on the visible rule list without requesting it", async () => {
  const { context, calls } = setup();
  const { nav } = views.automationsPage;
  const pages = [
    {
      pageId: "automations",
      href: "#automations",
      page: { id: "automations", nav: { section: "bottom" as const, ...nav }, nodes: [] },
    },
  ];
  const list = { name: "automation.rule.list", owner: "automation", description: "" };
  for (const operations of [[], [list]]) {
    const root = document.createElement("main");
    await SharedReact.act(() => {
      root.append(mountReactComponent(SidebarLinks, { ...context, pages, operations }));
    });
    assert.equal(Boolean(root.querySelector('a[href="#automations"]')), operations.length > 0);
  }
  assert.deepEqual(calls, []);
});

void test("unavailable glossary and evidence operations do not trigger fallback requests", async () => {
  const { context, calls } = setup();
  const glossary = document.createElement("main");
  const evidence = document.createElement("main");
  await SharedReact.act(() => {
    const unavailable = { ...context, operations: [] };
    glossary.append(mountReactComponent(Glossary, { ...unavailable, props: { glossary: views.glossary } }));
    evidence.append(mountReactComponent(ObjectPage, { ...unavailable, props: { evidencePanel: views.evidencePanel } }));
  });
  assert.ok(glossary.querySelector('[role="status"]'));
  assert.ok(glossary.querySelector('a[href="#catalog"]'));
  assert.equal(evidence.querySelector(".statement-section"), null);
  assert.deepEqual(calls, []);
});
