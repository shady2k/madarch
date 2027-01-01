import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext, UiLayout } from "../packages/contracts/ui/src/index.ts";
import ObjectPage from "../plugins/page/object/src/browser.tsx";
import EntityPagePlugin from "../plugins/ui/entity-page/src/browser.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();

const activeRoots: ReturnType<typeof createRoot>[] = [];
afterEach(() => {
  while (activeRoots.length) activeRoots.pop()?.unmount();
  document.body.innerHTML = "";
});

const flush = () => new Promise((r) => setTimeout(r, 30));
type StubProps = {
  value?: string;
  testId?: string;
  full?: string;
  iconOnly?: boolean;
  title?: ReactNode;
  metadata?: ReactNode;
  badge?: ReactNode;
  items?: readonly { id: string; label: string; value: string }[];
  format?: string;
  source?: string;
  children?: ReactNode;
};
const str = (v: ReactNode): string => (typeof v === "string" ? v : "");

function copyKeyStub(p: StubProps): ReactElement {
  const value = str(p.value);
  const button = createElement("button", {
    "data-testid": str(p.testId) || `copy-key-${value}`,
    "data-copy": str(p.full) || value,
  });
  return p.iconOnly ? button : createElement("span", null, value, button);
}

function entityPageStub(props: StubProps): ReactElement {
  const context = { props, component: () => () => createElement("button") };
  return createElement(EntityPagePlugin as never, { context, props } as never);
}

function makeStubComponents(missing = new Set<string>()) {
  const map: Record<string, (props: StubProps) => ReactElement> = {
    "ui.page-header": (p: StubProps) =>
      createElement(
        "header",
        { "data-testid": "header" },
        createElement("h1", null, str(p.title)),
        (p.metadata ?? p.badge)
          ? createElement("span", { "data-testid": "header-badge" }, p.metadata ?? p.badge)
          : null,
      ),
    "ui.breadcrumb": () => createElement("nav", null, "bc"),
    "ui.definition-list": (p: StubProps) =>
      createElement(
        "dl",
        { "data-testid": "props" },
        ...(p.items ?? []).map((it) =>
          createElement("div", { key: it.id, "data-prop": it.id }, `${it.label}:${it.value}`),
        ),
      ),
    "ui.reading-content": (p: StubProps) => createElement("div", { "data-reading": str(p.format) }, str(p.source)),
    "ui.diagram-frame": (p: StubProps) => createElement("div", { "data-diagram": str(p.format) }, str(p.source)),
    "ui.sequence-view": (p: StubProps) => createElement("div", { "data-sequence": "1" }, str(p.source)),
    "ui.disclosure": (p: StubProps) => createElement("details", null, p.children),
    "ui.button": () => createElement("button"),
    "ui.copy-key": copyKeyStub,
    "ui.badge": (p: StubProps) => createElement("span", null, p.children),
    "ui.alert": (p: StubProps) => createElement("div", { role: "alert" }, str(p.children)),
    "ui.entity-page": entityPageStub,
  };
  return {
    hasReactComponent: (id: string) => !missing.has(id) && Object.hasOwn(map, id),
    component: (id: string) => (props: object) => map[id]?.(props as StubProps) ?? null,
  };
}

const widgetLocales = {
  en: {
    "field-name": "Name",
    "field-status": "Status",
    "value-active": "Active",
    "rel-rel:forward": "Related to",
  },
};

function makeOps(kind = "milestone", owner = "milestone"): OperationDescriptor[] {
  return [
    {
      name: `${owner}.list`,
      owner,
      description: "list",
      entityKind: kind,
      collection: {
        space: "work",
        label: "Items",
        columns: ["name"],
        enumFields: ["status"],
        locales: widgetLocales,
        schemaOperation: `${owner}.schema`,
        detail: {
          operation: `${owner}.get`,
          idField: "id",
          inputField: "id",
          entityField: "entity",
          outgoingField: "outgoing",
          incomingField: "incoming",
        },
      },
    },
    { name: `${owner}.schema`, owner, description: "schema", entityKind: kind },
    { name: `${owner}.get`, owner, description: "get", entityKind: kind },
    {
      name: "block.list-by-owner",
      owner: "block",
      description: "blocks",
      entityKind: "doc.block",
      objectRole: "blocks",
    },
  ];
}

function mountPage(context: UiComponentContext) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeRoots.push(root);
  root.render(createElement(ObjectPage, { context }));
  return { host, root };
}

const baseCtx = (overrides: Partial<UiComponentContext>): UiComponentContext => ({
  instanceId: "obj-1",
  componentId: "page.object",
  operations: makeOps(),
  signal: new AbortController().signal,
  renderBlock: () => document.createElement("div"),
  renderComponent: () => Promise.resolve(document.createElement("div")),
  ...makeStubComponents(),
  invoke: () => Promise.reject(new Error("unmocked")),
  ...overrides,
});

test("an embedded relations diagram does not collapse the text card aside", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  activeRoots.push(root);
  root.render(
    <EntityPagePlugin
      context={baseCtx({})}
      props={{
        aside: "Relations",
        asideDisclosure: { label: "Relations (0)", returnLabel: "Return", renderHeader: (control) => control },
        document: (
          <div data-around-diagram="1">
            <div className="diagram-frame" />
          </div>
        ),
      }}
    />,
  );
  await flush();
  await flush();
  expect(host.querySelector('[data-slot="aside"]')?.className).not.toContain("min-[741px]:hidden");
});

const CUSTOM_LAYOUT: UiLayout = {
  version: "1.0.0",
  root: {
    kind: "group",
    instanceId: "root",
    axis: "column",
    children: [
      { kind: "region", instanceId: "r-t", region: "title" },
      { kind: "region", instanceId: "r-p", region: "properties" },
      { kind: "extension", instanceId: "e-1", extensionId: "ext.boom" },
      { kind: "region", instanceId: "r-b", region: "body" },
      { kind: "region", instanceId: "r-r", region: "relations" },
    ],
  },
};

function widgetInvoke(name: string) {
  if (name === "widget.schema") {
    return Promise.resolve({
      entityType: "widget",
      kind: "custom.widget",
      titleField: "name",
      fieldRules: { name: { type: "text" }, status: { type: "text" } },
      presentation: { version: "1.0.0", acceptsBlocks: true, bodyFields: [] },
    });
  }
  if (name === "widget.get") {
    return Promise.resolve({
      entity: { id: "w-1", entityType: "widget", name: "Widget Alpha", status: "active", version: 2 },
      outgoing: [{ toId: "w-2", relationType: "rel", targetKind: "custom.widget", label: "Widget Beta" }],
      incoming: [],
    });
  }
  return Promise.resolve({
    items: [
      { kind: "value", id: "b-1", format: "plain", value: "First block" },
      { kind: "value", id: "b-2", format: "plain", value: "Second block" },
    ],
  });
}

test("plugins/page/object renders base layout with ordered blocks and #object/ relations for any new type", async () => {
  const titles: Record<string, string> = {};
  const ctx = baseCtx({
    operations: makeOps("custom.widget", "widget"),
    activeTarget: { kind: "object", ref: { entityKind: "custom.widget", id: "w-1" } },
    setPageTitle: (k, v) => {
      titles[k] = v;
    },
    invoke: widgetInvoke,
  });
  const { host } = mountPage(ctx);
  await flush();
  await flush();
  expect(host.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode")).toBe("base");
  expect(host.textContent).toContain("Widget Alpha");
  expect(host.textContent).toContain("Related to");
  expect(host.textContent).toContain("Widget Beta");
  expect(host.textContent).toContain("Status:Active");
  expect(host.querySelector("[data-testid='header-badge']")?.textContent).toBe("Active");
  expect(host.textContent).toContain("First block");
  expect(host.textContent).toContain("Second block");
  expect(host.querySelector("a[href='#object/custom.widget/w-2']")).not.toBeNull();
  expect(Object.values(titles)).toContain("Widget Alpha");
});

function makeFallbackCtx(boom: () => ReactElement, revision: number) {
  const stub = makeStubComponents();
  return baseCtx({
    hasReactComponent: (id) => id === "ext.comp" || stub.hasReactComponent(id),
    activeTarget: { kind: "object", ref: { entityKind: "milestone", id: "ms-1" } },
    objectExtensions: [
      {
        extensionId: "ext.boom",
        extension: {
          kind: "block",
          entityKind: "milestone",
          label: "Boom",
          requiresAll: [],
          node: { componentId: "ext.comp", instanceId: "ext-node" },
        },
      },
    ],
    renderObjectExtension: () => createElement(boom),
    invoke: (name) =>
      Promise.resolve(
        name === "milestone.schema"
          ? {
              entityType: "milestone",
              kind: "milestone",
              titleField: "name",
              fieldRules: { name: { type: "text" } },
              presentation: { version: "1.0.0", acceptsBlocks: false, bodyFields: [], layout: CUSTOM_LAYOUT },
            }
          : {
              entity: { id: "ms-1", entityType: "milestone", name: "M1", version: revision },
              outgoing: [],
              incoming: [],
            },
      ),
  });
}

test("plugins/page/object falls back once to base layout on React error and recovers on version update", async () => {
  let shouldThrow = true;
  const Boom = (): ReactElement => {
    if (shouldThrow) throw new Error("boom");
    return createElement("div", { "data-testid": "ext-ok" }, "Extension OK");
  };
  const { host, root } = mountPage(makeFallbackCtx(Boom, 1));
  await flush();
  expect(host.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode")).toBe("base");
  expect(host.textContent).toContain("M1");
  shouldThrow = false;
  root.render(createElement(ObjectPage, { context: makeFallbackCtx(Boom, 2) }));
  await flush();
  expect(host.querySelector("[data-layout-mode]")?.getAttribute("data-layout-mode")).toBe("custom");
  expect(host.querySelector("[data-testid='ext-ok']")?.textContent).toBe("Extension OK");
});

test("plugins/page/object replaces a stale title on read denial", async () => {
  const titles: [string, string][] = [];
  const ctx = baseCtx({
    activeTarget: { kind: "object", ref: { entityKind: "milestone", id: "ms-secret" } },
    activeTab: {
      key: "|object:milestone:ms-secret",
      target: { kind: "object", ref: { entityKind: "milestone", id: "ms-secret" } },
      href: "#object/milestone/ms-secret",
      title: "Old Secret Title",
    },
    setPageTitle: (key, title) => titles.push([key, title]),
    invoke: () => Promise.reject(new Error("forbidden")),
  });
  const { host } = mountPage(ctx);
  await flush();
  expect(host.querySelector("[role='alert']")).not.toBeNull();
  expect(titles).toContainEqual(["|object:milestone:ms-secret", "Unavailable"]);
});
