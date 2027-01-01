import "./dom.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type {
  UiButtonProps,
  UiChoiceMenuProps,
  UiComponentContext,
  UiPageHeaderProps,
  UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import { readerRole, roleSetFromState } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import SettingsView from "../plugins/page/settings/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import ReaderRoleSwitcher from "../plugins/ui/reader-role-switcher/src/browser.tsx";
import WorkspaceSettingsPlugin from "../plugins/ui/workspace-settings/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const stored = () =>
  JSON.parse(localStorage.getItem("madarch.reader-role") ?? "{}") as { readerRole?: string; chosen?: boolean };
const settingsReplies = new Map([["template.state", { applied: true, preset: { views: PM.views }, state: null }]]);
const activeRoles = () => roleSetFromState({ applied: true, preset: { views: PM.views } });
const resetRole = () => {
  localStorage.removeItem("madarch.reader-role");
  readerRole.sync();
};
afterEach(resetRole);

const expectedRoles = [
  ["all", "All"],
  ["analyst", "Analyst"],
  ["architect", "Architect"],
  ["developer", "Developer"],
  ["product", "Product"],
  ["tester", "Tester"],
  ["designer", "Designer"],
  ["operations", "Operations"],
  ["security", "Security"],
] as const;

function ChoiceMenu({ props }: UiReactComponentProps<UiChoiceMenuProps>) {
  if (!props) return null;
  return SharedReact.createElement(
    "select",
    {
      "data-testid": props.testId,
      "aria-label": props.label,
      value: props.value,
      onChange: (event: { target: { value: string } }) => {
        props.onChange(event.target.value);
      },
    },
    props.options.map(({ value, label }) => SharedReact.createElement("option", { key: value, value }, label)),
  );
}

async function renderRoleNode(props?: UiComponentContext["props"], withRoles = true): Promise<HTMLElement> {
  const slots = loadSlots([
    { ...react, url: "/ui/0.js", componentId: "ui.reader-role-switcher", render: ReaderRoleSwitcher },
    { ...react, url: "/ui/1.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.card", render: CardPlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.choice-menu", render: ChoiceMenu },
  ]);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      {
        componentId: "ui.reader-role-switcher",
        instanceId: "role-switcher",
        ...(props ? { props } : {}),
      },
      [],
      () => Promise.resolve({}),
      new AbortController().signal,
      withRoles ? { roles: activeRoles() } : {},
    );
  });
  assert.ok(el);
  return el;
}

async function changeSelect(select: HTMLSelectElement, value: string): Promise<void> {
  await SharedReact.act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

void test("header role switcher reads the page role set, persists changes and hides without roles", async () => {
  resetRole();
  const absent = await renderRoleNode(undefined, false);
  assert.equal(absent.querySelector('[data-testid="role-switcher"]'), null);
  assert.equal(absent.textContent, "");

  const host = await renderRoleNode();
  const select = host.querySelector<HTMLSelectElement>('select[data-testid="role-switcher"]');
  assert.ok(select);
  assert.equal(select.getAttribute("aria-label"), "Reading role");
  assert.deepEqual(
    [...select.options].map((opt) => [opt.value, opt.textContent]),
    expectedRoles,
  );
  assert.equal(select.value, "all");

  for (const [role] of expectedRoles) {
    await changeSelect(select, role);
    assert.deepEqual(stored(), { readerRole: role, chosen: true });
    assert.deepEqual(readerRole.read(), { role, chosen: true });
    assert.equal(select.value, role);
  }

  const reloaded = await renderRoleNode();
  const restored = reloaded.querySelector<HTMLSelectElement>('select[data-testid="role-switcher"]');
  assert.ok(restored);
  assert.equal(restored.value, "security");
});

function StubHeader({ props }: UiReactComponentProps<UiPageHeaderProps>) {
  return SharedReact.createElement("h2", null, props?.title);
}

function StubButton({ props }: UiReactComponentProps<UiButtonProps>) {
  return SharedReact.createElement(
    "button",
    {
      type: "button",
      onClick: () => {
        const onClick = props?.onClick;
        if (typeof onClick === "function") (onClick as () => void)();
      },
    },
    props?.children,
  );
}

function StubTabs() {
  return null;
}

async function mountSettings(withRoles: boolean): Promise<HTMLElement> {
  const slots = loadSlots([
    { ...react, url: "/ui/settings.js", componentId: "page.settings", render: SettingsView },
    { ...react, url: "/ui/header.js", componentId: "ui.page-header", render: StubHeader },
    { ...react, url: "/ui/button.js", componentId: "ui.button", render: StubButton },
    { ...react, url: "/ui/tabs.js", componentId: "ui.tabs", render: StubTabs },
    {
      ...react,
      url: "/ui/workspace-settings.js",
      componentId: "ui.workspace-settings",
      render: WorkspaceSettingsPlugin,
    },
  ]);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      {
        componentId: "page.settings",
        instanceId: "settings-1",
      },
      [],
      (name) => Promise.resolve(settingsReplies.get(name) ?? {}),
      new AbortController().signal,
      withRoles ? { roles: activeRoles() } : {},
    );
  });
  assert.ok(el);
  return el;
}

void test("personal settings reads roles from the workspace context, not template state", async () => {
  resetRole();
  const without = await mountSettings(false);
  assert.equal(without.textContent.includes("Reading role"), false);
  assert.equal(
    [...without.querySelectorAll("button")].some((button) => button.textContent.trim() === "Analyst"),
    false,
  );

  const host = await mountSettings(true);
  assert.ok(host.textContent.includes("Reading role"));
  for (const [role, label] of expectedRoles) {
    const button = [...host.querySelectorAll("button")].find((entry) => entry.textContent.trim() === label);
    assert.ok(button, label);
    await SharedReact.act(() => {
      button.click();
    });
    assert.deepEqual(stored(), { readerRole: role, chosen: true });
    assert.deepEqual(readerRole.read(), { role, chosen: true });
  }
});
