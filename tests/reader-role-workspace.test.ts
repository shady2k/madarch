import "./dom.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { mountWorkspaceRoot } from "../plugins/interface/web/src/react-mount.tsx";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import ReaderRoleSwitcher from "../plugins/ui/reader-role-switcher/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;

function RoleProbe({ context }: UiReactComponentProps) {
  const ids = context.roles?.roles.map((role) => role.id).join(",") ?? "none";
  const Switcher = context.component("ui.reader-role-switcher");
  return SharedReact.createElement(
    "div",
    null,
    SharedReact.createElement("p", { "data-testid": "roles-probe" }, ids),
    context.roles ? SharedReact.createElement(Switcher, { variant: "first-visit" }) : null,
  );
}

function workspaceSlots() {
  return loadSlots([
    {
      slot: "page",
      version: "1.0.0",
      url: "/ui/p0.js",
      pageId: "home",
      page: {
        id: "home",
        title: "Project Map",
        defaultRoute: { priority: 1 },
        nodes: [{ componentId: "page.probe", instanceId: "probe-1", props: { roleSource: PM.views.roleSource } }],
      },
    },
    { ...react, url: "/ui/probe.js", componentId: "page.probe", render: RoleProbe },
    { ...react, url: "/ui/0.js", componentId: "ui.shell", render: ShellPlugin },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.input", render: InputPlugin },
    { ...react, url: "/ui/4.js", componentId: "ui.icon", render: IconPlugin },
    { ...react, url: "/ui/5.js", componentId: "ui.search", render: SearchPlugin },
    { ...react, url: "/ui/6.js", componentId: "ui.space-switcher", render: SpaceSwitcherPlugin },
    { ...react, url: "/ui/7.js", componentId: "nav.sidebar", render: SidebarPlugin },
    { ...react, url: "/ui/8.js", componentId: "ui.sheet", render: SheetPlugin },
    { ...react, url: "/ui/9.js", componentId: "ui.choice-menu", render: ChoiceMenuPlugin },
    { ...react, url: "/ui/10.js", componentId: "ui.tabs", render: TabsPlugin },
    { ...react, url: "/ui/11.js", componentId: "ui.reader-role-switcher", render: ReaderRoleSwitcher },
  ]);
}

function stateResponse(applied: boolean): Response {
  return Response.json({
    value: { applied, preset: { views: PM.views }, state: applied ? { title: "Product management" } : null },
  });
}

function fetchResponse(url: URL, applied: boolean, ops: readonly OperationDescriptor[]): Response {
  if (url.pathname === "/api/operations") {
    return Response.json(url.searchParams.get("include") === "descriptors" ? ops : ops.map((op) => op.name));
  }
  if (url.pathname === "/api/operations/describe") return Response.json(ops[0]);
  if (url.pathname === "/api/operations/invoke") {
    return url.searchParams.get("name") === "template.state" ? stateResponse(applied) : Response.json({ value: {} });
  }
  return new Response("Not found", { status: 404 });
}

function stubFetch(t: TestContext, applied: boolean) {
  const original = globalThis.fetch;
  const ops: OperationDescriptor[] = [
    { name: "template.state", owner: "product-management", description: "Template state" },
  ];
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = ((input: string | URL | Request) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(fetchResponse(new URL(rawUrl, "http://localhost"), applied, ops));
  }) as typeof fetch;
}

async function drain(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

async function mountRoleWorkspace(t: TestContext, applied: boolean) {
  stubFetch(t, applied);
  const host = document.body.appendChild(document.createElement("div"));
  const previousHash = location.hash;
  location.hash = "#";
  await SharedReact.act(() => {
    mountWorkspaceRoot(
      host,
      SharedReact.createElement(WorkspaceApp, { slots: workspaceSlots(), rootComponentId: "ui.shell" }),
    );
  });
  await SharedReact.act(async () => {
    await drain();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  t.after(() => {
    location.hash = previousHash;
    host.remove();
  });
  return host;
}

void test("workspace template state supplies roles to header, page prompt and settings source", async (t) => {
  const clean = await mountRoleWorkspace(t, false);
  assert.equal(clean.querySelector('[data-testid="roles-probe"]')?.textContent, "none");
  assert.equal(clean.querySelector('[data-testid="role-switcher"]'), null);
  assert.equal(clean.querySelector('[data-testid="role-first-visit"]'), null);

  const applied = await mountRoleWorkspace(t, true);
  assert.equal(applied.querySelector('[data-testid="roles-probe"]')?.textContent, "all,analyst,architect,developer");
  assert.ok(applied.querySelector('[data-testid="role-switcher"]'));
  assert.ok(applied.querySelector('[data-testid="role-first-visit"]'));
});
