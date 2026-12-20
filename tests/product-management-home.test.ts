import assert from "node:assert/strict";
import { test } from "node:test";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { uiPlugin, type UiContribution, type UiToken } from "../packages/contracts/ui/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createWeb } from "../plugins/interface/web/src/index.ts";
import { createSidebar, sidebarUi } from "../plugins/nav/sidebar/src/index.ts";
import { createHome, homeUi } from "../plugins/view/home/src/index.ts";
import { createCollection, collectionUi } from "../plugins/view/collection/src/index.ts";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import renderHome from "../plugins/view/home/src/browser.ts";
import renderSidebar from "../plugins/nav/sidebar/src/browser.ts";
import { createProductManagementRuntime } from "./product-management-template.test.ts";

interface FakeEl {
  tagName: string;
  textContent: string;
  children: FakeEl[];
  append(...n: FakeEl[]): void;
  prepend(...n: FakeEl[]): void;
  setAttribute(): void;
  addEventListener(): void;
}

const makeFakeEl = (tag: string): FakeEl => {
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    textContent: "",
    children: [],
    append: (...n) => void el.children.push(...n),
    prepend: (...n) => void el.children.unshift(...n),
    setAttribute: () => {},
    addEventListener: () => {},
  };
  return el;
};

const byTag = (root: FakeEl, tag: string): FakeEl[] => [
  ...(root.tagName === tag ? [root] : []),
  ...root.children.flatMap((c) => byTag(c, tag)),
];

const emptyHost = {
  current: () => ({
    principal: { id: "pm-owner" },
    workspaceId: "pm-space-1",
    revision: "1",
    permissions: [],
    opaque: undefined,
    signal: new AbortController().signal,
  }),
  subscribe: () => () => {},
};

async function fetchUiSlots(port: number, homeSlot?: readonly [UiToken, ReturnType<typeof uiPlugin>]) {
  const slots = [
    [sidebarUi, createSidebar()],
    ...(homeSlot ? [homeSlot] : []),
    [collectionUi, createCollection()],
  ] as const;
  const tokens = slots.map(([t]) => t);
  const holder: { k?: ReturnType<typeof createKernel> } = {};
  const health = () => holder.k?.health() ?? { live: false, ready: false };
  const web = createWeb({ health, plugins: () => [], port }, tokens);
  const k = createKernel({
    plugins: [createOperations({ host: emptyHost, providers: [] }), ...slots.map(([, p]) => p), web],
    grants: {
      ...Object.fromEntries(tokens.map(({ name }) => [name, { read: [], provide: [name] }])),
      operations: { read: [], provide: ["operations.v1"] },
      web: { read: ["operations.v1", ...tokens.map(({ name }) => name)], provide: [] },
    },
  });
  holder.k = k;
  await k.start();
  const ui = (await (await fetch(`http://127.0.0.1:${String(port)}/api/ui`)).json()) as UiContribution[];
  await k.stop();
  return ui;
}

void test("home plugin renders via UI Kit, is replaceable without editing web, and nav hides Operations/Plugins", async () => {
  const rt = createProductManagementRuntime(createMemoryGraphStorage(), PRODUCT_MANAGEMENT_PRESET.permissions);
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, "document", { value: { createElement: makeFakeEl }, configurable: true });
  await rt.kernel.start();
  try {
    await rt.call("template.apply", { requestId: "apply-home" });
    const descriptors = await rt.describeAll();
    const navLinks = byTag(renderSidebar(descriptors) as unknown as FakeEl, "A").map((a) => a.textContent);
    assert.ok(navLinks.length >= 13 && !navLinks.includes("Operations") && !navLinks.includes("Plugins"));
    const homeEl = (await renderHome({
      operations: descriptors,
      invoke: (op, input) => rt.call(op, input),
      signal: new AbortController().signal,
      renderBlock: (_format, source) =>
        Object.assign(makeFakeEl("p"), { textContent: source }) as unknown as HTMLElement,
    })) as unknown as FakeEl;
    assert.equal(byTag(homeEl, "H1")[0]?.textContent, "Система управления продуктом");
    assert.equal(byTag(homeEl, "SECTION").length, 13);
  } finally {
    Object.defineProperty(globalThis, "document", { value: prevDoc, configurable: true });
    await rt.kernel.stop();
  }
  assert.ok((await fetchUiSlots(17841, [homeUi, createHome()])).some((c) => c.slot === "home"));
  const customUi: UiToken = { name: "view.custom-home.v1" };
  const custom = uiPlugin(customUi, {
    slot: "home",
    entry: new URL("../plugins/view/home/src/browser.ts", import.meta.url).pathname,
  });
  assert.ok((await fetchUiSlots(17842, [customUi, custom])).some((c) => c.slot === "home"));
  assert.ok(!(await fetchUiSlots(17843)).some((c) => c.slot === "home"));
});
