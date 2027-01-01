import "./dom.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiPageDefinition } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { mountWorkspaceRoot } from "../plugins/interface/web/src/react-mount.tsx";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import { bootLocalization } from "../plugins/platform/i18n/src/browser.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type PageSpec = Readonly<{ pageId: string; page: UiPageDefinition }>;

const WORKSPACE_PAGES: readonly PageSpec[] = [
  { pageId: "home", page: { id: "home", title: "Project Map", defaultRoute: { priority: 1 }, nodes: [] } },
  {
    pageId: "onboarding",
    page: {
      id: "onboarding",
      title: "Setup",
      defaultRoute: { priority: 10, when: { operation: "repository.list", select: "items.0", exists: false } },
      nodes: [],
    },
  },
  {
    pageId: "automations",
    page: {
      id: "automations",
      title: "Automations",
      route: { prefix: "automations" },
      nav: { icon: "history", section: "top", anyOperation: ["automation.rule.list"] },
      nodes: [],
    },
  },
];

function pageSpec(pageId: string, page: Omit<UiPageDefinition, "nodes">): PageSpec {
  return { pageId, page: { ...page, nodes: [] } };
}

function makeWorkspaceSlots(pages: readonly PageSpec[] = WORKSPACE_PAGES) {
  const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
  return loadSlots([
    ...pages.map(({ pageId, page }, i) => ({
      slot: "page" as const,
      version: "1.0.0",
      url: `/ui/p${String(i)}.js`,
      pageId,
      page,
    })),
    { ...react, url: "/ui/0.js", componentId: "ui.shell", render: ShellPlugin },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.input", render: InputPlugin },
    { ...react, url: "/ui/4.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/5.js", componentId: "ui.search", render: SearchPlugin },
    { ...react, url: "/ui/6.js", componentId: "ui.space-switcher", render: SpaceSwitcherPlugin },
    { ...react, url: "/ui/7.js", componentId: "nav.sidebar", render: SidebarPlugin },
    { ...react, url: "/ui/navigation.js", componentId: "ui.navigation", render: NavigationUi },
    { ...react, url: "/ui/navigation-heading.js", componentId: "ui.navigation-heading", render: NavigationUi },
    { ...react, url: "/ui/project-navigation.js", componentId: "ui.project-navigation", render: NavigationUi },
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: SheetPlugin },
    { ...react, url: "/ui/9.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
    { ...react, url: "/ui/10.js", componentId: "ui.tabs", render: TabsPlugin },
  ]);
}

const REPORT_PAGES: readonly PageSpec[] = [
  pageSpec("reports-hidden", {
    id: "reports-hidden",
    title: "Hidden",
    route: { prefix: "broken" },
    nav: { icon: "file-text", section: "top", anyOperation: ["missing.op"] },
  }),
  pageSpec("reports-primary", {
    id: "reports",
    title: "Reports fallback",
    locales: { en: { title: "Reports" } },
    route: { prefix: "reports" },
    nav: { icon: "file-text", section: "top" },
  }),
  pageSpec("reports-duplicate", {
    id: "reports-shadow",
    title: "Reports Shadow fallback",
    locales: { en: { title: "Reports Shadow" } },
    route: { prefix: "reports-shadow" },
  }),
  pageSpec("reports-item", {
    id: "reports-item",
    title: "Report Item",
    route: { prefix: "reports" },
    nav: { icon: "file-text", section: "top" },
  }),
];

type WorkspaceReply = { items: readonly { id: string }[] };

function stubWorkspaceFetch(
  t: TestContext,
  ops: readonly OperationDescriptor[],
  onInvoke: (name: string) => Promise<WorkspaceReply>,
) {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl, "http://localhost");
    if (url.pathname === "/api/operations") {
      return Response.json(url.searchParams.get("include") === "descriptors" ? ops : ops.map((op) => op.name));
    }
    if (url.pathname === "/api/operations/describe") {
      const name = url.searchParams.get("name");
      return Response.json(ops.find((op) => op.name === name));
    }
    if (url.pathname === "/api/operations/invoke") {
      const name = url.searchParams.get("name") ?? "";
      return Response.json({ value: await onInvoke(name) });
    }
    return new Response("Not found", { status: 404 });
  }) as typeof fetch;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function drainMicrotasks(turns = 8): Promise<void> {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
}

async function mountWorkspace(
  t: TestContext,
  pages: readonly PageSpec[] | undefined,
  ops: readonly OperationDescriptor[],
  onInvoke: (name: string) => Promise<WorkspaceReply>,
  initialHash: string,
) {
  stubWorkspaceFetch(t, ops, onInvoke);
  const slots = makeWorkspaceSlots(pages);
  const host = document.createElement("div");
  document.body.append(host);
  const previousHash = location.hash;
  location.hash = initialHash;
  await SharedReact.act(() => {
    mountWorkspaceRoot(host, SharedReact.createElement(WorkspaceApp, { slots, rootComponentId: "ui.shell" }));
  });
  await SharedReact.act(async () => {
    await drainMicrotasks();
  });
  return {
    host,
    navigate: async (hash: string, waitFor?: Promise<void>) => {
      await SharedReact.act(() => {
        location.hash = hash;
        window.dispatchEvent(new Event("hashchange"));
      });
      if (waitFor) await waitFor;
      await SharedReact.act(async () => {
        await drainMicrotasks();
      });
    },
    cleanup: () => {
      location.hash = previousHash;
      host.remove();
    },
  };
}

void test("WorkspaceApp transitions from #automations to conditional default route without flashing fallback title", async (t) => {
  const repository = { name: "repository.list", owner: "repo", description: "Repositories" };
  const ops: OperationDescriptor[] = [
    { name: "automation.rule.list", owner: "automation-operations", description: "Automation rules" },
    repository,
  ];
  const invokeEntered = deferred<undefined>();
  const reposResult = deferred<WorkspaceReply>();
  const app = await mountWorkspace(
    t,
    undefined,
    ops,
    (name) => {
      if (name !== repository.name) return Promise.resolve({ items: [] });
      invokeEntered.resolve(undefined);
      return reposResult.promise;
    },
    "#automations",
  );
  t.after(app.cleanup);
  const tabTitles = () => [...app.host.querySelectorAll('[role="tab"]')].map((el) => el.textContent.trim());
  assert.deepEqual(tabTitles(), ["Automations"]);

  await app.navigate("#", invokeEntered.promise);
  assert.deepEqual(tabTitles(), ["Automations"]);
  assert.equal(tabTitles().includes("Project Map"), false);
  await SharedReact.act(async () => {
    reposResult.resolve({ items: [] });
    await drainMicrotasks();
  });
  assert.deepEqual(tabTitles(), ["Automations", "Setup"]);
  assert.equal(app.host.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim(), "Setup");
});

void test("WorkspaceApp keeps localized titles and sidebar state tied to canonical pages", async (t) => {
  const previousLocalization = localization();
  const documentLanguage = document.documentElement.lang;
  t.after(() => {
    installLocalization(previousLocalization);
    document.documentElement.lang = documentLanguage;
  });
  await bootLocalization({});
  const app = await mountWorkspace(t, REPORT_PAGES, [], () => Promise.resolve({ items: [] }), "#reports");
  t.after(app.cleanup);
  const activeTitle = () => app.host.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim();
  const nav = app.host.querySelector("aside#app-nav");
  assert.ok(nav);
  assert.equal(nav.querySelector('a[href="#broken"]'), null);
  const reportLinks = nav.querySelectorAll('a[href="#reports"]');
  assert.equal(reportLinks.length, 1);
  assert.equal(reportLinks[0]?.textContent.trim(), "Reports");
  assert.equal(reportLinks[0].getAttribute("aria-current"), "page");
  assert.equal(activeTitle(), "Reports");
  await app.navigate("#reports-shadow");
  assert.equal(nav.querySelector('a[href="#reports"]')?.getAttribute("aria-current"), null);
  assert.equal(activeTitle(), "Reports Shadow");
});
