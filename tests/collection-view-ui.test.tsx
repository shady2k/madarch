import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  RowsResult,
  UiCollectionViewProps,
  UiComponentContext,
  UiIntent,
} from "../packages/contracts/ui/src/index.ts";
import ButtonComponent from "../plugins/ui/button/src/browser.tsx";
import CardComponent from "../plugins/ui/card/src/browser.tsx";
import CollectionViewComponent from "../plugins/ui/collection-view/src/browser.tsx";
import { createCollectionView } from "../plugins/ui/collection-view/src/index.ts";
import IconComponent from "../plugins/ui/icon/src/browser.tsx";
import InputComponent from "../plugins/ui/input/src/browser.tsx";
import TableComponent from "../plugins/ui/table/src/browser.tsx";
import TabsComponent from "../plugins/ui/tabs/src/browser.tsx";
import ViewInspectorComponent from "../plugins/ui/view-inspector/src/browser.tsx";
import ViewOptionsComponent from "../plugins/ui/view-options/src/browser.tsx";
import ViewSelectorComponent from "../plugins/ui/view-selector/src/browser.tsx";
import ViewToolsComponent from "../plugins/ui/view-tools/src/browser.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) {
    act(() => {
      r.unmount();
    });
  }
  document.body.innerHTML = "";
});

const REGISTRY: Record<string, (args: { context: UiComponentContext; props?: unknown }) => unknown> = {
  "ui.button": ButtonComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.card": CardComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.input": InputComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.icon": IconComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.table": TableComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.tabs": TabsComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.view-selector": ViewSelectorComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.view-tools": ViewToolsComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.view-options": ViewOptionsComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.view-inspector": ViewInspectorComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
  "ui.collection-view": CollectionViewComponent as (args: { context: UiComponentContext; props?: unknown }) => unknown,
};

function makeContext(): UiComponentContext {
  const ctx: UiComponentContext = {
    instanceId: "test-root",
    componentId: "ui.collection-view",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    component: (id) => {
      const fn = REGISTRY[id];
      return ((p: Record<string, unknown>) =>
        fn ? fn({ context: { ...ctx, componentId: id, props: p }, props: p }) : null) as never;
    },
    dataRenderer: (format, version) =>
      format === "row-set" && version === "1.0.0" ? ctx.component("ui.collection-view") : undefined,
  };
  return ctx;
}

const SAMPLE_DATA: RowsResult = {
  format: "row-set",
  version: "1.0.0",
  source: { entityKind: "query", id: "qry-1" },
  entityKind: "task",
  idField: "id",
  keyField: "key",
  titleField: "title",
  total: 2,
  offset: 0,
  limit: 25,
  rows: [
    { id: "t-1", key: "TSK-1", title: "Alpha", status: "in_progress" },
    { id: "t-2", key: "TSK-2", title: "Beta", status: "todo" },
  ],
  view: { display: "table", density: "normal", columns: ["key", "title", "status"] },
};

const SAMPLE_FIELDS = [
  { key: "key", label: "Key", format: "text", sortable: true },
  { key: "title", label: "Title", format: "text", sortable: true },
  { key: "status", label: "Status", format: "text", sortable: true },
] as const;

test("collection-view plugin publishes only component slot with row-set renders metadata", () => {
  const plugin = createCollectionView();
  let provided: unknown;
  void plugin.setup({
    provide: (_tok: unknown, val: unknown) => {
      provided = val;
    },
  } as never);
  const mod = provided as { slot: string; componentId: string; renders: { format: string; version: string } };
  assert.equal(mod.slot, "component");
  assert.equal(mod.componentId, "ui.collection-view");
  assert.deepEqual(mod.renders, { format: "row-set", version: "1.0.0" });
});

const BASE_PROPS: Omit<UiCollectionViewProps, "onIntent" | "allowed"> = {
  data: SAMPLE_DATA,
  views: [{ ref: { entityKind: "saved-view", id: "v-1" }, title: "All items" }],
  active: { entityKind: "saved-view", id: "v-1" },
  fields: SAMPLE_FIELDS,
  state: { search: "", offset: 0, limit: 25, busy: false },
};
const ALL_ALLOWED: UiCollectionViewProps["allowed"] = [
  "open",
  "select-view",
  "search",
  "page",
  "preview",
  "save-as",
  "about",
];

function stubDesktop(desktop: boolean): () => void {
  const original = window.matchMedia;
  window.matchMedia = (query) => Object.defineProperty(original.call(window, query), "matches", { value: desktop });
  return () => {
    window.matchMedia = original;
  };
}

for (const desktop of [true, false]) {
  test(`collection table opens a record only when allowed (${desktop ? "desktop" : "mobile"})`, () => {
    const restore = stubDesktop(desktop);
    try {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      const ctx = makeContext();
      const intents: UiIntent[] = [];
      const onIntent = (intent: UiIntent) => {
        intents.push(intent);
      };
      const render = (allowed: UiCollectionViewProps["allowed"]) => {
        act(() => {
          root.render(<CollectionViewComponent context={ctx} props={{ ...BASE_PROPS, allowed, onIntent }} />);
        });
        const records = host.querySelector(desktop ? "table tbody" : '[data-testid="mobile-record-list"]');
        assert.ok(records);
        return records;
      };
      const controls = (records: Element) => [...records.querySelectorAll("button, a[href]")];
      const entry = controls(render(["open"])).find((control) => control.textContent === "Alpha");
      assert.ok(entry instanceof HTMLButtonElement, "a record title should be actionable");
      act(() => {
        entry.click();
      });
      assert.deepEqual(intents, [{ kind: "open", ref: { entityKind: "task", id: "t-1" } }]);
      const readOnly = render([]);
      assert.match(readOnly.textContent, /Alpha/);
      assert.equal(
        controls(readOnly).some((control) => control.textContent === "Alpha"),
        false,
      );
      assert.equal(intents.length, 1);
    } finally {
      restore();
    }
  });
}

function mountTwoInstances(intentsA: UiIntent[], intentsB: UiIntent[]) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  const pushA = (e: UiIntent) => {
    intentsA.push(e);
  };
  const pushB = (e: UiIntent) => {
    intentsB.push(e);
  };
  act(() => {
    root.render(
      <div>
        <div data-testid="inst-a">
          <CollectionViewComponent context={ctx} props={{ ...BASE_PROPS, allowed: ALL_ALLOWED, onIntent: pushA }} />
        </div>
        <div data-testid="inst-b">
          <CollectionViewComponent
            context={ctx}
            props={{ ...BASE_PROPS, allowed: ["open", "search", "about"], onIntent: pushB }}
          />
        </div>
      </div>,
    );
  });
  return host;
}

test("collection-view renders selector, tools, inspector, sortable table, and isolates two instances", () => {
  const [intentsA, intentsB]: [UiIntent[], UiIntent[]] = [[], []];
  const host = mountTwoInstances(intentsA, intentsB);
  const instA = host.querySelector('[data-testid="inst-a"]');
  const instB = host.querySelector('[data-testid="inst-b"]');
  assert.ok(instA && instB);
  assert.ok(instA.querySelector('[data-testid="view-save-as"]'));
  assert.equal(instB.querySelector('[data-testid="view-save-as"]'), null);
  act(() => {
    (instA.querySelector('[data-testid="view-tool-columns"]') as HTMLElement).click();
  });
  assert.ok(instA.querySelector('[data-testid="view-inspector"]'));
  assert.equal(instB.querySelector('[data-testid="view-inspector"]'), null);
  act(() => {
    (instA.querySelector('[data-testid="view-tool-view"]') as HTMLElement).click();
  });
  act(() => {
    (instA.querySelector('[data-testid="view-mode-board"]') as HTMLElement).click();
    (instA.querySelector('[data-testid="table-sort-title"]') as HTMLElement).click();
  });
  assert.equal(
    intentsA.some((i) => i.kind === "preview" && i.settings.display === "board"),
    true,
  );
  assert.equal(
    intentsA.some((i) => i.kind === "preview" && i.settings.sort?.field === "title"),
    true,
  );
  assert.equal(intentsB.length, 0);
});

function toggleRowProps(toggled: boolean[], opened: string[]): UiCollectionViewProps {
  return {
    ...BASE_PROPS,
    allowed: [],
    onIntent: () => {},
    hideChrome: true,
    compact: true,
    rowControls: (row) => {
      const id = typeof row.id === "string" ? row.id : "";
      const title = typeof row.title === "string" ? row.title : "";
      return {
        testId: `row-${id}`,
        toggle: {
          checked: false,
          label: title,
          onChange: (next) => {
            toggled.push(next);
          },
        },
        onOpen: () => {
          opened.push(id);
        },
        actions: [{ id: "run", label: "Run", disabled: true, title: "Enable first", onClick: () => {} }],
      };
    },
  };
}

test("collection-view supports rowControls toggle, disabled action tooltip, hideChrome, and compact width", () => {
  const [toggled, opened]: [boolean[], string[]] = [[], []];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  act(() => {
    root.render(<CollectionViewComponent context={ctx} props={toggleRowProps(toggled, opened)} />);
  });
  assert.equal(host.querySelector('[data-testid="view-save-as"]'), null);
  const row = host.querySelector('[data-testid="row-t-1"]');
  assert.ok(row);
  const sw = row.querySelector<HTMLButtonElement>('button[role="switch"]');
  assert.ok(sw);
  assert.equal(sw.getAttribute("aria-checked"), "false");
  act(() => {
    sw.click();
  });
  assert.deepEqual(toggled, [true]);
  const runBtn = [...row.querySelectorAll("button")].find((b) => b.textContent === "Run");
  assert.ok(runBtn);
  assert.equal(runBtn.disabled, true);
  const describedBy = runBtn.getAttribute("aria-describedby");
  assert.ok(describedBy);
  const reasonEl = row.querySelector<HTMLElement>(`#${CSS.escape(describedBy)}`);
  assert.ok(reasonEl);
  assert.equal(reasonEl.textContent, "Enable first");
  assert.equal(reasonEl.tabIndex, 0);
  assert.ok(host.querySelector(".ui-table-wrap")?.className.includes("max-w-[760px]"));
});

test("board view stretches columns and starts equal-height cards at 112px", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  act(() => {
    root.render(
      <CollectionViewComponent
        context={ctx}
        props={{
          ...BASE_PROPS,
          data: { ...SAMPLE_DATA, view: { display: "board", groupBy: "status", density: "normal" } },
          allowed: ["open"],
          onIntent: () => {},
        }}
      />,
    );
  });
  const board = host.querySelector<HTMLElement>('[data-testid="collection-board"]');
  assert.ok(board?.className.includes("items-stretch"));
  if (!board) throw new Error("missing collection board");
  const column = board.firstElementChild as HTMLElement | null;
  assert.ok(column?.className.includes("justify-start"));
  const cards = [...board.querySelectorAll<HTMLElement>(".ui-card")];
  assert.equal(cards.length, 2);
  assert.ok(
    cards.every(
      (card) =>
        card.className.includes("min-h-[112px]") &&
        card.className.includes("justify-start") &&
        !/\bp-[23]\b/.test(card.className),
    ),
  );
});
