import "./dom.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { UiChoiceMenuProps, UiReactComponentProps } from "../packages/contracts/ui/src/index.ts";
import { readerRole, roleSetFromState } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import { loadSettingsData } from "../plugins/page/settings/src/model.ts";
import { PersonalSettings } from "../plugins/page/settings/src/personal.tsx";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import ReaderRoleSwitcher from "../plugins/ui/reader-role-switcher/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const stored = () => JSON.parse(localStorage.getItem("madarch.reader-role") ?? "{}") as Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v : "");
const activeRoles = () => roleSetFromState({ applied: true, preset: { views: PM.views } });
const resetRole = () => {
  localStorage.removeItem("madarch.reader-role");
  readerRole.sync();
};
afterEach(resetRole);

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

async function renderRoleNode(props?: Record<string, unknown>, withRoles = true): Promise<HTMLElement> {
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
    [
      ["all", "All"],
      ["analyst", "Analyst"],
      ["architect", "Architect"],
      ["developer", "Developer"],
    ],
  );
  assert.equal(select.value, "all");

  await changeSelect(select, "architect");
  assert.deepEqual(stored(), { readerRole: "architect", chosen: true });
  assert.deepEqual(readerRole.read(), { role: "architect", chosen: true });
  assert.equal(select.value, "architect");

  const reloaded = await renderRoleNode();
  const restored = reloaded.querySelector<HTMLSelectElement>('select[data-testid="role-switcher"]');
  assert.ok(restored);
  assert.equal(restored.value, "architect");
});

function StubHeader({ props }: { readonly props?: Record<string, unknown> }) {
  return SharedReact.createElement("h2", null, text(props?.title));
}

function StubButton({ props }: { readonly props?: Record<string, unknown> }) {
  return SharedReact.createElement(
    "button",
    {
      type: "button",
      onClick: () => {
        const onClick = props?.onClick;
        if (typeof onClick === "function") (onClick as () => void)();
      },
    },
    text(props?.children),
  );
}

async function loadRoles(applied: boolean): Promise<ReturnType<typeof activeRoles>> {
  const result = await loadSettingsData({
    instanceId: "settings-probe",
    componentId: "page.settings",
    operations: ["template.state", "workspace.current", "marketplace.list"].map((name) => ({
      name,
      owner: name.split(".")[0] ?? name,
      description: name,
    })),
    invoke: (name) =>
      Promise.resolve(
        name === "template.state" ? { applied, preset: { views: PM.views }, state: applied ? {} : null } : {},
      ),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: () => () => null,
  });
  return result.roles;
}

async function mountSettings(withRoles: boolean): Promise<HTMLElement> {
  const roleSet = await loadRoles(withRoles);
  const slots = loadSlots([
    {
      ...react,
      url: "/ui/settings.js",
      componentId: "page.settings",
      render: ({ context }: UiReactComponentProps) =>
        SharedReact.createElement(PersonalSettings, {
          context,
          ...(roleSet ? { roles: roleSet } : {}),
        }),
    },
    { ...react, url: "/ui/header.js", componentId: "ui.page-header", render: StubHeader },
    { ...react, url: "/ui/button.js", componentId: "ui.button", render: StubButton },
  ]);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      {
        componentId: "page.settings",
        instanceId: "settings-1",
      },
      [],
      () => Promise.resolve({}),
      new AbortController().signal,
    );
  });
  assert.ok(el);
  return el;
}

void test("personal settings shows a role choice only when roles are declared and saves the pick", async () => {
  resetRole();
  assert.equal(await loadRoles(false), undefined);
  const loaded = await loadRoles(true);
  assert.deepEqual(loaded, activeRoles());
  const without = await mountSettings(false);
  assert.equal(without.textContent.includes("Reading role"), false);
  assert.equal(
    [...without.querySelectorAll("button")].some((button) => button.textContent.trim() === "Analyst"),
    false,
  );

  const host = await mountSettings(true);
  assert.ok(host.textContent.includes("Reading role"));
  const analyst = [...host.querySelectorAll("button")].find((button) => button.textContent.trim() === "Analyst");
  assert.ok(analyst);
  await SharedReact.act(() => {
    analyst.click();
  });
  assert.deepEqual(stored(), { readerRole: "analyst", chosen: true });
  assert.deepEqual(readerRole.read(), { role: "analyst", chosen: true });
});
