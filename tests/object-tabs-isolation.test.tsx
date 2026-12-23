import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import type { UiActiveTab, UiComponentContext, UiComponentType } from "../packages/contracts/ui/src/index.ts";
import { OpenPageTabs } from "../plugins/ui/shell/src/page-tabs.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  while (roots.length) roots.pop()?.unmount();
  document.body.innerHTML = "";
});

const flush = () => new Promise((r) => setTimeout(r, 30));

function makeTabsCtx(discoveryCurrent: boolean): UiComponentContext {
  const Tabs: UiComponentType<{ items: readonly { id: string; label: string; href?: string }[] }> = ({ items }) =>
    createElement(
      "div",
      { "data-testid": "tabs" },
      ...items.map((it) => createElement("span", { key: it.id, "data-tab": it.id }, it.label)),
    );
  return {
    instanceId: "tabs-1",
    componentId: "ui.shell",
    operations: [],
    signal: new AbortController().signal,
    discoveryCurrent,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: <P extends object>() => Tabs as unknown as UiComponentType<P>,
    invoke: () => Promise.reject(new Error("unused")),
  };
}

function tabFor(id: string, space: string, title: string): UiActiveTab {
  const target = { kind: "object" as const, ref: { entityKind: "milestone", id } };
  return { key: `${space}:object:milestone:${id}`, target, href: `#object/milestone/${id}`, title };
}

test("OpenPageTabs never leaks inactive or active object titles across workspace switches or access revocation", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  const [t1, t2] = [tabFor("ms-1", "1", "Secret Alpha"), tabFor("ms-2", "1", "Secret Beta")];
  const titles = { [t1.key]: "Secret Alpha", [t2.key]: "Secret Beta" };
  const renderTabs = (cur: boolean, tab: UiActiveTab, map: Readonly<Record<string, string>>) => {
    const id = tab.target.kind === "object" ? tab.target.ref.id : "";
    root.render(
      createElement(OpenPageTabs, {
        context: makeTabsCtx(cur),
        route: ["object", "milestone", id],
        activeTab: tab,
        pageTitles: map,
      }),
    );
  };

  renderTabs(true, t1, titles);
  await flush();
  renderTabs(true, t2, titles);
  await flush();
  expect(host.textContent).toContain("Secret Alpha");
  expect(host.textContent).toContain("Secret Beta");

  renderTabs(true, t2, { [t2.key]: "Secret Beta" });
  await flush();
  expect(host.textContent).not.toContain("Secret Alpha");
  expect(host.textContent).toContain("ms-1");

  renderTabs(false, t2, {});
  await flush();
  expect(host.textContent).not.toContain("Secret Beta");
  renderTabs(true, tabFor("ms-2", "2", "ms-2"), {});
  await flush();
  expect(host.textContent).not.toContain("Secret Alpha");
  expect(host.textContent).not.toContain("Secret Beta");
});
