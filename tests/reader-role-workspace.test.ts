import "./dom.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { readerRole, type UiPageDefinition, type UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { mountWorkspaceRoot } from "../plugins/interface/web/src/react-mount.tsx";
import { WorkspaceApp } from "../plugins/interface/web/src/workspace-app.tsx";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import ReaderRoleSwitcher from "../plugins/ui/reader-role-switcher/src/browser.tsx";
import SearchPlugin from "../plugins/ui/search/src/browser.tsx";
import SheetPlugin from "../plugins/ui/sheet/src/browser.tsx";
import ShellPlugin from "../plugins/ui/shell/src/browser.tsx";
import SpaceSwitcherPlugin from "../plugins/ui/space-switcher/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import SidebarPlugin from "../plugins/nav/sidebar/src/browser.tsx";
import NavigationUi from "../plugins/ui/navigation/src/browser.tsx";
import WorkspaceSettingsPlugin from "../plugins/ui/workspace-settings/src/browser.tsx";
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

const COMPONENT_SLOTS = [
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
  { ...react, url: "/ui/11.js", componentId: "ui.page-header", render: PageHeaderPlugin },
  { ...react, url: "/ui/12.js", componentId: "ui.reader-role-switcher", render: ReaderRoleSwitcher },
  { ...react, url: "/ui/card.js", componentId: "ui.card", render: CardPlugin },
  { ...react, url: "/ui/workspace-settings.js", componentId: "ui.workspace-settings", render: WorkspaceSettingsPlugin },
  { ...react, url: "/ui/13.js", componentId: "page.settings", render: SettingsView },
] as const;

function pageSlot(url: string, pageId: string, page: UiPageDefinition) {
  return { slot: "page" as const, version: "1.0.0", url, pageId, page };
}

function workspaceSlots() {
  return loadSlots([
    pageSlot("/ui/p0.js", "home", {
      id: "home",
      title: "Project Map",
      defaultRoute: { priority: 1 },
      nodes: [{ componentId: "page.probe", instanceId: "probe-1", props: { roleSource: PM.views.roleSource } }],
    }),
    { ...react, url: "/ui/probe.js", componentId: "page.probe", render: RoleProbe },
    ...COMPONENT_SLOTS,
  ]);
}

const DECLARED_SOURCE = { operation: "preset.roles" };
const DECLARED_ROLES = {
  defaultRole: "reviewer",
  presentation: PM.views.roles.presentation,
  roles: [
    { id: "reviewer", labelKey: "role-analyst" },
    { id: "operator", labelKey: "role-architect" },
  ],
};
const DECLARED_STATE = { applied: true, preset: { views: { roles: DECLARED_ROLES } } };

function settingsSlots() {
  return loadSlots([
    pageSlot("/ui/s0.js", "home", {
      id: "home",
      title: "Project Map",
      defaultRoute: { priority: 1 },
      nodes: [{ componentId: "page.home", instanceId: "home-1", props: { roleSource: DECLARED_SOURCE } }],
    }),
    pageSlot("/ui/s1.js", "settings", {
      id: "settings",
      title: "Settings",
      route: { prefix: "settings" },
      nodes: [{ componentId: "page.settings", instanceId: "settings-1" }],
    }),
    ...COMPONENT_SLOTS,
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

const SETTINGS_OPS: readonly OperationDescriptor[] = [
  { name: "preset.roles", owner: "preset", description: "Declared roles" },
  { name: "template.state", owner: "product-management", description: "Template state" },
  { name: "workspace.current", owner: "workspace", description: "Workspace" },
  { name: "marketplace.list", owner: "marketplace", description: "Marketplace" },
];

const settingsValues = new Map<string, object>([
  ["preset.roles", DECLARED_STATE],
  ["template.state", { applied: true, preset: { views: PM.views }, state: {} }],
]);

function settingsResponse(url: URL): Response {
  if (url.pathname === "/api/operations") {
    const descriptors = url.searchParams.get("include") === "descriptors";
    return Response.json(descriptors ? SETTINGS_OPS : SETTINGS_OPS.map((op) => op.name));
  }
  if (url.pathname === "/api/operations/describe") {
    return Response.json(SETTINGS_OPS.find((op) => op.name === url.searchParams.get("name")) ?? SETTINGS_OPS[0]);
  }
  if (url.pathname !== "/api/operations/invoke") return new Response("Not found", { status: 404 });
  const name = url.searchParams.get("name");
  return Response.json({ value: name === null ? {} : (settingsValues.get(name) ?? {}) });
}

function stubSettingsFetch(t: TestContext) {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = ((input: string | URL | Request) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(settingsResponse(new URL(rawUrl, "http://localhost")));
  }) as typeof fetch;
}

async function drain(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

async function settle(): Promise<void> {
  await SharedReact.act(async () => {
    await drain();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function mountWorkspacePage(
  t: TestContext,
  slots: ReturnType<typeof loadSlots>,
  hash: string,
): Promise<HTMLElement> {
  const host = document.body.appendChild(document.createElement("div"));
  const previousHash = location.hash;
  location.hash = hash;
  await SharedReact.act(() => {
    mountWorkspaceRoot(host, SharedReact.createElement(WorkspaceApp, { slots, rootComponentId: "ui.shell" }));
  });
  await settle();
  t.after(() => {
    location.hash = previousHash;
    host.remove();
  });
  return host;
}

async function mountRoleWorkspace(t: TestContext, applied: boolean) {
  stubFetch(t, applied);
  return mountWorkspacePage(t, workspaceSlots(), "#");
}

async function mountSettingsWorkspace(t: TestContext) {
  stubSettingsFetch(t);
  return mountWorkspacePage(t, settingsSlots(), "#settings");
}

void test("workspace template state supplies roles to header, page prompt and settings source", async (t) => {
  const clean = await mountRoleWorkspace(t, false);
  assert.equal(clean.querySelector('[data-testid="roles-probe"]')?.textContent, "none");
  assert.equal(clean.querySelector('[data-testid="role-switcher"]'), null);
  assert.equal(clean.querySelector('[data-testid="role-first-visit"]'), null);

  const applied = await mountRoleWorkspace(t, true);
  assert.equal(
    applied.querySelector('[data-testid="roles-probe"]')?.textContent,
    "all,analyst,architect,developer,product,tester,designer,operations,security",
  );
  assert.ok(applied.querySelector('[data-testid="role-switcher"]'));
  assert.ok(applied.querySelector('[data-testid="role-first-visit"]'));
});

void test("declared role source drives both shell switcher and personal settings", async (t) => {
  localStorage.removeItem("madarch.reader-role");
  readerRole.sync();
  t.after(() => {
    localStorage.removeItem("madarch.reader-role");
    readerRole.sync();
  });
  const host = await mountSettingsWorkspace(t);
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="role-switcher"]');
  assert.ok(trigger);
  assert.equal(trigger.getAttribute("aria-label"), "Reading role: Analyst");
  const buttons = () => [...host.querySelectorAll("button")];
  const roleButton = (label: string) => buttons().find((button) => button.textContent.trim() === label);
  assert.ok(roleButton("Analyst"));
  const architect = roleButton("Architect");
  assert.ok(architect);
  assert.equal(roleButton("All"), undefined);
  await SharedReact.act(() => {
    architect.click();
  });
  assert.equal(trigger.getAttribute("aria-label"), "Reading role: Architect");
  assert.deepEqual(readerRole.read(), { role: "operator", chosen: true });
});
