import "./dom.ts";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { readerRole, roleSetFromState, type UiPageHeaderProps } from "../packages/contracts/ui/src/index.ts";
import { loadSlots } from "../plugins/interface/web/src/slots.ts";
import HomeView from "../plugins/page/home/src/browser.tsx";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import ReaderRoleSwitcher from "../plugins/ui/reader-role-switcher/src/browser.tsx";
import { SharedReact } from "./ui-platform-widgets.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const react = { slot: "component", version: "1.0.0", framework: "react" } as const;
const roles = roleSetFromState({ applied: true, preset: { views: PM.views } });
assert.ok(roles);
const makeOp = (name: string): OperationDescriptor => ({
  name,
  owner: name.split(".")[0] ?? name,
  description: name,
});
const OPS = ["component.list", "use-case.list", "milestone.list", "task.list"].map((name) => ({
  ...makeOp(name),
  entityKind: name.split(".")[0] ?? name,
  collection: { space: "S", label: name, columns: ["title"] },
}));
const listsByName = new Map(OPS.map((op) => [op.name, op]));
const LIST = { kind: "list", operation: "component.list" } as const;
const CONFIG = {
  projection: { titleFields: ["title"], summaryFields: [], dateField: "updatedAt" },
  sections: [
    { key: "arch", labelKey: "architecture", items: [LIST] },
    { key: "domains", labelKey: "domains", items: [{ kind: "list", operation: "use-case.list" }] },
    {
      key: "work",
      labelKey: "work",
      items: [
        { kind: "link", operation: "task.list", labelKey: "tasks" },
        { kind: "list", operation: "milestone.list" },
      ],
    },
  ],
};
const resetRole = () => {
  localStorage.removeItem("madarch.reader-role");
  readerRole.sync();
};
afterEach(resetRole);

function Stub({ props }: { readonly props?: UiPageHeaderProps }) {
  return SharedReact.createElement("header", null, typeof props?.title === "string" ? props.title : "");
}

async function mountHome(withRoles = true): Promise<HTMLElement> {
  const slots = loadSlots([
    { ...react, url: "/ui/home.js", componentId: "page.home", render: HomeView },
    { ...react, url: "/ui/0.js", componentId: "ui.card", render: CardPlugin },
    { ...react, url: "/ui/1.js", componentId: "ui.badge", render: BadgePlugin },
    { ...react, url: "/ui/2.js", componentId: "ui.disclosure", render: DisclosurePlugin },
    { ...react, url: "/ui/3.js", componentId: "ui.button", render: ButtonPlugin },
    { ...react, url: "/ui/4.js", componentId: "ui.page-header", render: Stub },
    { ...react, url: "/ui/5.js", componentId: "ui.tabs", render: Stub },
    { ...react, url: "/ui/6.js", componentId: "ui.reader-role-switcher", render: ReaderRoleSwitcher },
  ]);
  let el: HTMLElement | undefined;
  await SharedReact.act(async () => {
    el = await slots.renderComponent(
      { componentId: "page.home", instanceId: "home-main", props: CONFIG },
      OPS,
      (name) =>
        Promise.resolve(
          listsByName.has(name) ? { items: [{ id: name, title: `Record ${name}`, updatedAt: "2026-01-01" }] } : {},
        ),
      new AbortController().signal,
      withRoles ? { roles } : {},
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  assert.ok(el);
  return el;
}

function disclosures(host: HTMLElement): Record<string, boolean> {
  return Object.fromEntries(
    [...host.querySelectorAll("details")].map((item) => [item.querySelector("summary")?.textContent ?? "", item.open]),
  );
}

void test("switching between named roles on an open home page updates expanded sections", async () => {
  readerRole.set("analyst");
  const host = await mountHome();
  assert.deepEqual(disclosures(host), {
    Architecture: false,
    "Domains and scenarios": true,
    Work: true,
  });
  const arch = [...host.querySelectorAll("details")].find(
    (item) => item.querySelector("summary")?.textContent === "Architecture",
  );
  const title = arch?.querySelector("h3 a");
  assert.ok(title);
  assert.equal(title.getAttribute("href"), "#catalog");
  assert.equal(title.textContent, "Architecture");
  assert.ok(host.textContent.includes("Record component.list"));

  await SharedReact.act(() => {
    readerRole.set("architect");
  });
  assert.deepEqual(disclosures(host), {
    Architecture: true,
    "Domains and scenarios": true,
    Work: false,
  });
});

void test("home omits the role prompt and role disclosures when the workspace has no roles", async () => {
  const host = await mountHome(false);
  assert.equal(host.querySelector('[data-testid="role-first-visit"]'), null);
  assert.equal(host.querySelectorAll("details").length, 0);
});
