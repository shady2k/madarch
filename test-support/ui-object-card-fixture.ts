import "../plugins/renderer/mermaid/src/dom-init.ts";
import type { ReactElement } from "react";
import { __modules } from "../plugins/interface/web/src/platform-runtime.ts";
import { type UiReactComponent, type UiShellProps, hashHref } from "../packages/contracts/ui/src/index.ts";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import { createVersionBus } from "../plugins/interface/web/src/react-registry.tsx";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
import { SharedReact } from "../tests/ui-platform-widgets.ts";
import ObjectPage from "../plugins/view/object-page/src/browser.tsx";
import Tabs from "../plugins/ui/tabs/src/browser.tsx";
import Header from "../plugins/ui/page-header/src/browser.tsx";
import Definitions from "../plugins/ui/definition-list/src/browser.tsx";

export const { createElement } = SharedReact;
const { createRoot } = __modules["react-dom/client"] as {
  createRoot: (node: HTMLElement) => { render(node: ReactElement): void; unmount(): void };
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
export const component = (componentId: string, render: UiReactComponent): BrowserContribution => ({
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
export const tab: Extract<BrowserContribution, { slot: "object-extension" }> = {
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
export const flush = () =>
  SharedReact.act(async () => {
    await new Promise((r) => setTimeout(r, 15));
  });

export const notes = component("fixture.notes", ({ context }) =>
  createElement("p", null, `Notes for ${context.objectCard?.id ?? "?"}`),
);

export function fixture(includeNotes = true) {
  const slots = loadSlots([
    component("ui.shell", Shell),
    component("fixture.card", ObjectPage),
    component("ui.tabs", Tabs),
    component("ui.page-header", Header),
    component("ui.definition-list", Definitions),
    card,
    ...(includeNotes ? [tab, notes] : []),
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

type Fixture = Pick<ReturnType<typeof fixture>, "slots"> & {
  fetchFixture: (input: string | Request | URL, init?: RequestInit) => Promise<Response>;
};

export async function withWorkspace(
  f: Fixture,
  href: string,
  verify: (host: HTMLElement, access: ReturnType<typeof createVersionBus>) => Promise<void>,
) {
  const { slots, fetchFixture } = f;
  const access = createVersionBus();
  const saved = { fetch: globalThis.fetch, href: location.href };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  globalThis.fetch = fetchFixture as unknown as typeof fetch;
  try {
    history.replaceState(null, "", href);
    const render = () => {
      root.render(createElement(WorkspaceApp, { slots, access, rootComponentId: "ui.shell" }));
    };
    await SharedReact.act(render);
    await verify(host, access);
  } finally {
    await SharedReact.act(() => {
      root.unmount();
    });
    host.remove();
    globalThis.fetch = saved.fetch;
    history.replaceState(null, "", saved.href);
  }
}

export const cardHref = hashHref("card", "sample.list", "a");
