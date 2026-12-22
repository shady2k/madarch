import "../plugins/renderer/mermaid/src/dom-init.ts";
import { test, expect } from "bun:test";
import type { ReactElement } from "react";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { type UiReactComponent, type UiShellProps, hashHref } from "../packages/contracts/ui/src/index.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import { createVersionBus } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { SharedReact } from "./ui-platform-widgets.ts";
import ObjectPage from "../plugins/view/object-page/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";

const { createElement } = SharedReact;
const { createRoot } = __modules["react-dom/client"] as {
  createRoot: (node: HTMLElement) => { render(node: ReactElement): void; unmount(): void };
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const component = (componentId: string, render: UiReactComponent): BrowserContribution => ({
  slot: "component",
  version: "1.0.0",
  url: "/fixture",
  framework: "react",
  componentId,
  render,
});
const Shell: UiReactComponent<UiShellProps> = ({ props }) => createElement("main", null, props?.children);
const card: BrowserContribution = {
  slot: "page",
  version: "1.0.0",
  url: "/card",
  pageId: "card",
  page: { id: "card", route: { prefix: "card" }, nodes: [{ instanceId: "card", componentId: "fixture.card" }] },
};
const tab: Extract<BrowserContribution, { slot: "object-extension" }> = {
  slot: "object-extension",
  version: "1.0.0",
  extensionId: "view.fixture:notes",
  extension: {
    kind: "tab",
    defaultPriority: 1,
    entityKind: "example.record",
    label: "Notes",
    requiresAll: ["notes.list"],
    node: { instanceId: "notes", componentId: "fixture.notes" },
  },
};
const descriptors = [
  {
    name: "sample.list",
    owner: "sample",
    description: "Records",
    entityKind: "example.record",
    collection: {
      label: "Record",
      space: "Example",
      detail: { operation: "sample.get", inputField: "id", entityField: "entity" },
    },
  },
  { name: "sample.get", owner: "sample", description: "Read a record" },
];
const flush = () =>
  SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });

function fixture() {
  const slots = loadSlots([
    component("ui.shell", Shell),
    component("fixture.card", ObjectPage),
    component("ui.tabs", Tabs),
    component("ui.page-header", Header),
    component("ui.definition-list", Definitions),
    card,
    tab,
    component("fixture.notes", ({ context }) => createElement("p", null, `Notes for ${context.objectCard?.id ?? "?"}`)),
  ]);
  let allowed = true;
  const fetchFixture = (input: string | Request | URL) =>
    Promise.resolve(
      Response.json(
        (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).startsWith(
          "/api/operations?",
        )
          ? [...descriptors, ...(allowed ? [{ name: "notes.list", owner: "notes", description: "Notes" }] : [])]
          : { value: { entity: { id: "a", title: "The card", version: 7, summary: "Base record" } } },
      ),
    );
  return {
    slots,
    fetchFixture,
    revoke: () => {
      allowed = false;
    },
  };
}

test("open card survives a broken extension, live removal and access invalidation", async () => {
  const { slots, fetchFixture, revoke } = fixture();
  const access = createVersionBus();
  const saved = { fetch: globalThis.fetch, href: location.href };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  globalThis.fetch = fetchFixture as unknown as typeof fetch;
  try {
    history.replaceState(null, "", hashHref("card", "sample.list", "a"));
    await SharedReact.act(() => {
      root.render(createElement(WorkspaceApp, { slots, access, rootComponentId: "ui.shell" }));
    });
    await verifyLifecycle(host, slots, access, revoke);
  } finally {
    await SharedReact.act(() => {
      root.unmount();
    });
    host.remove();
    globalThis.fetch = saved.fetch;
    history.replaceState(null, "", saved.href);
  }
});

async function verifyLifecycle(
  host: HTMLElement,
  slots: ReturnType<typeof loadSlots>,
  access: ReturnType<typeof createVersionBus>,
  revoke: () => void,
) {
  await flush();
  expect(host.textContent).toContain("Notes for a");
  await SharedReact.act(() => {
    slots.update([
      component("fixture.notes", () => {
        throw new Error("private fixture error");
      }),
    ]);
  });
  expect(host.textContent).toContain("The card");
  expect(host.textContent).not.toContain("private fixture error");
  await SharedReact.act(() => {
    slots.update({ changed: [], removed: [{ slot: "object-extension", id: tab.extensionId }] });
  });
  await flush();
  expect(host.textContent).toContain("Base record");
  expect(host.textContent).not.toContain("Notes");
  await SharedReact.act(() => {
    slots.update([tab, tab, component("fixture.notes", () => createElement("p", null, "Notes restored"))]);
  });
  await flush();
  expect(host.textContent).toContain("Notes restored");
  expect([...host.querySelectorAll('[role="tab"]')].filter((node) => node.textContent === "Notes")).toHaveLength(1);
  revoke();
  await SharedReact.act(access.bump);
  await flush();
  expect(host.textContent).not.toContain("Notes restored");
  expect(host.textContent).toContain("Base record");
}
