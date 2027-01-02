import assert from "node:assert/strict";
import { afterEach, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  RowsResult,
  UiCollectionViewProps,
  UiComponentContext,
  UiIntent,
} from "../packages/contracts/ui/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { fixtureComponent, inspectFixtureUi } from "../test-support/ui-fixture-component.ts";
import BadgeComponent from "../plugins/ui/badge/src/browser.tsx";
import ButtonComponent from "../plugins/ui/button/src/browser.tsx";
import CollectionViewComponent from "../plugins/ui/collection-view/src/browser.tsx";
import { collectionViewUi, createCollectionView } from "../plugins/ui/collection-view/src/index.ts";
import IconComponent from "../plugins/ui/icon/src/browser.tsx";
import InputComponent from "../plugins/ui/input/src/browser.tsx";
import TableComponent from "../plugins/ui/table/src/browser.tsx";
import { formatCellValue, isLabelListColumn } from "../plugins/ui/table/src/table-config.ts";
import TabsComponent from "../plugins/ui/tabs/src/browser.tsx";
import ViewDescriptionComponent from "../plugins/ui/view-description/src/browser.tsx";
import ViewInspectorComponent from "../plugins/ui/view-inspector/src/browser.tsx";
import ViewOptionsComponent from "../plugins/ui/view-options/src/browser.tsx";
import ViewSelectorComponent from "../plugins/ui/view-selector/src/browser.tsx";
import ViewToolsComponent from "../plugins/ui/view-tools/src/browser.tsx";

if (typeof document === "undefined") GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const r of roots.splice(0)) {
    act(() => {
      r.unmount();
    });
  }
  document.body.innerHTML = "";
});

const REGISTRY: Readonly<Record<string, (props: object, context: UiComponentContext) => ReactElement | null>> = {
  "ui.badge": fixtureComponent(BadgeComponent),
  "ui.button": fixtureComponent(ButtonComponent),
  "ui.input": fixtureComponent(InputComponent),
  "ui.icon": fixtureComponent(IconComponent),
  "ui.table": fixtureComponent(TableComponent),
  "ui.tabs": fixtureComponent(TabsComponent),
  "ui.view-description": fixtureComponent(ViewDescriptionComponent),
  "ui.view-selector": fixtureComponent(ViewSelectorComponent),
  "ui.view-tools": fixtureComponent(ViewToolsComponent),
  "ui.view-options": fixtureComponent(ViewOptionsComponent),
  "ui.view-inspector": fixtureComponent(ViewInspectorComponent),
  "ui.collection-view": fixtureComponent(CollectionViewComponent),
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
    component: (id) => (props: object) =>
      REGISTRY[id]?.(props, { ...ctx, componentId: id, props: { ...props } }) ?? null,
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

test("collection-view plugin publishes only component slot with row-set renders metadata", async () => {
  const kernel = createKernel({
    plugins: [createCollectionView()],
    inspectExtensions: inspectFixtureUi,
    grants: {
      [collectionViewUi.name]: {
        provide: [{ ...collectionViewUi, extensions: [{ slot: "component", id: collectionViewUi.name }] }],
      },
    },
  });
  await kernel.start();
  try {
    const module = await kernel.use(collectionViewUi, (value) => value);
    assert.ok("slot" in module && module.slot === "component");
    assert.equal(module.componentId, "ui.collection-view");
    assert.deepEqual(module.renders, { format: "row-set", version: "1.0.0" });
  } finally {
    await kernel.stop();
  }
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

test("system default row-set keeps its header compact and shows late label-list columns on mobile", () => {
  const restore = stubDesktop(false);
  try {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push(root);
    const participants = { key: "participants", label: "Participants", format: "text", sortable: true };
    act(() => {
      root.render(
        <CollectionViewComponent
          context={makeContext()}
          props={{
            ...BASE_PROPS,
            data: {
              ...SAMPLE_DATA,
              systemView: true,
              labelListFields: [participants.key],
              rows: [{ id: "t-1", title: "Alpha", participants: '[{"id":"actor","label":"Actor"}]' }],
              view: {
                columns: ["title", "key", "status", "notes", participants.key],
                sort: { field: "title", direction: "asc" },
              },
            },
            views: BASE_PROPS.views.map((view) => ({ ...view, isDefault: true })),
            fields: [...SAMPLE_FIELDS, participants],
            allowed: ALL_ALLOWED,
            onIntent: () => {},
          }}
        />,
      );
    });
    assert.equal(host.querySelector('[data-testid="view-description"]'), null);
    const records = host.querySelector('[data-testid="mobile-record-list"]');
    assert.match(records?.textContent ?? "", /Actor/);
    assert.doesNotMatch(records?.textContent ?? "", /"label"/);
  } finally {
    restore();
  }
});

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
    (instA.querySelector('[data-testid="view-display-switcher"] [data-tab-id="board"]') as HTMLElement).click();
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

const SELECTOR_DESCRIPTION_PROPS = {
  views: [
    { ref: { entityKind: "saved-view" as const, id: "v-1" }, title: "All items" },
    { ref: { entityKind: "saved-view" as const, id: "v-2" }, title: "Mine", isDefault: true },
  ],
  active: { entityKind: "saved-view" as const, id: "v-1" },
  description: {
    title: "All items",
    settings: {
      display: "board" as const,
      density: "compact" as const,
      columns: ["title", "status"],
      filter: { op: "eq" as const, field: "status", value: "in_progress" },
      sort: { field: "status", direction: "desc" as const },
      groupBy: "status",
    },
    fields: [
      { key: "title", label: "Title", format: "text", sortable: true },
      { key: "status", label: "Status", format: "text", sortable: true },
    ],
    isDefault: false,
  },
  canSave: false,
  canAbout: false,
  onSelect: () => {},
  onSaveAs: () => {},
  onAbout: () => {},
};

test("view-selector forwards the active view description and settings", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  act(() => {
    root.render(<ViewSelectorComponent context={ctx} props={SELECTOR_DESCRIPTION_PROPS} />);
  });
  assert.equal(host.querySelector('[data-testid="view-description-title"]')?.textContent, "All items");
  assert.equal(
    host.querySelector('[data-testid="view-description-summary"]')?.textContent,
    "Board · Compact · 2 columns",
  );
  assert.ok(host.querySelector('[data-testid="view-description-filter"]'));
  assert.match(host.textContent, /Sort: Status \(descending\)/);
  assert.match(host.textContent, /Group: Status/);
});

test("view-description delegates the make-default action and disables it when busy", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  let clicks = 0;
  const onSetDefault = () => {
    clicks += 1;
  };
  act(() => {
    root.render(
      <ViewDescriptionComponent context={ctx} props={{ title: "All items", canSetDefault: true, onSetDefault }} />,
    );
  });
  const button = host.querySelector<HTMLButtonElement>('[data-testid="view-description-set-default"]');
  assert.ok(button);
  assert.equal(button.disabled, false);
  act(() => {
    button.click();
  });
  assert.equal(clicks, 1);
  act(() => {
    root.render(
      <ViewDescriptionComponent
        context={ctx}
        props={{ title: "All items", canSetDefault: true, busy: true, onSetDefault }}
      />,
    );
  });
  assert.equal(host.querySelector<HTMLButtonElement>('[data-testid="view-description-set-default"]')?.disabled, true);
});

test("view-description ignores empty filter groups and keeps nested active filters", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  act(() => {
    root.render(
      <ViewDescriptionComponent
        context={ctx}
        props={{ title: "All items", settings: { filter: { op: "and", items: [] } } }}
      />,
    );
  });
  assert.equal(host.querySelector('[data-testid="view-description-filter"]'), null);
  act(() => {
    root.render(
      <ViewDescriptionComponent
        context={ctx}
        props={{
          title: "All items",
          settings: {
            filter: {
              op: "or",
              items: [
                { op: "and", items: [] },
                { op: "eq", field: "status", value: "todo" },
              ],
            },
          },
        }}
      />,
    );
  });
  assert.ok(host.querySelector('[data-testid="view-description-filter"]'));
});

test("view-description handles empty input and marks default views", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  act(() => {
    root.render(<ViewDescriptionComponent context={ctx} props={{ isDefault: true }} />);
  });
  assert.equal(host.querySelector('[data-testid="view-description-title"]')?.textContent, "Untitled view");
  assert.equal(host.querySelector('[data-testid="view-description"]')?.getAttribute("data-default"), "true");
  assert.ok(host.querySelector('[data-testid="view-description-default"]'));
  assert.equal(host.querySelector('[data-testid="view-description-set-default"]'), null);
});

test("view-selector shows compact default badge without full description when active view is default", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  act(() => {
    root.render(
      <ViewSelectorComponent
        context={ctx}
        props={{
          views: [{ ref: { entityKind: "saved-view" as const, id: "v-default" }, title: "List", isDefault: true }],
          active: { entityKind: "saved-view" as const, id: "v-default" },
          canSave: true,
          canAbout: true,
          onSelect: () => {},
          onSaveAs: () => {},
          onAbout: () => {},
        }}
      />,
    );
  });
  assert.equal(host.querySelector('[data-testid="view-description"]'), null);
  assert.equal(host.querySelector('[data-testid="view-description-default"]')?.textContent, "Default view");
  const actions = host.querySelector('[data-testid="view-selector-actions"]');
  assert.ok(actions);
  assert.equal(actions.className.split(/\s+/).includes("w-full"), false);
});

test("table formats label-list JSON only for declared labelListFields", () => {
  const json = '[{"id":"owner","label":"Владелец"},{"id":"agent","label":"Агент"}]';
  assert.equal(formatCellValue(json), json);
  assert.equal(formatCellValue(json, false), json);
  assert.equal(formatCellValue(json, true), "Владелец, Агент");
  assert.equal(formatCellValue("plain text", true), "plain text");

  const ctx = {
    operations: [
      {
        name: "demo.list",
        owner: "demo",
        description: "List demo records",
        collection: {
          space: "Demo",
          label: "Demo",
          columns: ["name", "participants", "notes"],
          labelListFields: ["participants"],
        },
      },
    ],
  } satisfies Pick<UiComponentContext, "operations">;
  assert.equal(isLabelListColumn(ctx, "demo.list", "participants"), true);
  assert.equal(isLabelListColumn(ctx, "demo.list", "notes"), false);
  assert.equal(isLabelListColumn(ctx, undefined, "participants"), false);
  assert.equal(isLabelListColumn(ctx, undefined, "participants", new Set(["participants"])), true);
  assert.equal(isLabelListColumn(ctx, "demo.list", "participants", new Set()), false);
  assert.equal(isLabelListColumn(ctx, undefined, "teamMembers", new Set(["teammembers"])), true);
  assert.equal(formatCellValue([], true), "");
});

test("columns inspector opens as an overlay without shifting the table and closes on Escape", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  const props: UiCollectionViewProps = { ...BASE_PROPS, allowed: ALL_ALLOWED, onIntent: () => {} };
  act(() => {
    root.render(<CollectionViewComponent context={ctx} props={props} />);
  });
  const btn = host.querySelector<HTMLButtonElement>('[data-testid="view-tool-columns"]');
  assert.ok(btn);
  act(() => {
    btn.click();
  });
  const overlay = host.querySelector('[data-testid="view-inspector-overlay"]');
  assert.ok(overlay);
  assert.ok(overlay.className.includes("absolute"));
  assert.ok(overlay.querySelector('[data-testid="view-inspector"]'));
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  assert.equal(host.querySelector('[data-testid="view-inspector-overlay"]'), null);
});

test("collection-view renders centered empty state with custom action", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const ctx = makeContext();
  const emptyProps: UiCollectionViewProps = {
    ...BASE_PROPS,
    allowed: ALL_ALLOWED,
    onIntent: () => {},
    data: { ...BASE_PROPS.data, rows: [], total: 0 },
    empty: {
      title: "Записей пока нет",
      description: "Создайте первую запись.",
      testId: "list-empty",
      action: (
        <button type="button" data-testid="empty-create">
          + Создать запись
        </button>
      ),
    },
  };
  act(() => {
    root.render(<CollectionViewComponent context={ctx} props={emptyProps} />);
  });
  const emptyEl = host.querySelector('[data-testid="list-empty"]');
  assert.ok(emptyEl);
  assert.ok(emptyEl.className.includes("items-center"));
  assert.ok(emptyEl.className.includes("text-center"));
  assert.ok(emptyEl.className.includes("px-0"));
  assert.ok(emptyEl.className.includes("pt-9"));
  assert.ok(emptyEl.className.includes("pb-12"));
  assert.ok(emptyEl.className.includes("sm:py-12"));
  assert.ok(!emptyEl.className.includes("border-line"));
  assert.equal(emptyEl.querySelector('[data-testid="empty-create"]')?.textContent, "+ Создать запись");
  assert.match(host.querySelector('[data-testid="view-count"]')?.textContent ?? "", /^(0 records|0 записей)$/);
  const searchInput = host.querySelector('[data-testid="view-search-input"]');
  assert.match(searchInput?.getAttribute("placeholder") ?? "", /^(Title or code|Название или код)$/);
  assert.ok(!(searchInput?.getAttribute("class") ?? "").includes("max-w-[320px]"));
});

function renderWithCreateActions(props: Partial<UiCollectionViewProps>): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const base: UiCollectionViewProps = {
    ...BASE_PROPS,
    allowed: ALL_ALLOWED,
    hideViewDescription: true,
    viewActions: (
      <button type="button" data-testid="toolbar-create">
        Создать
      </button>
    ),
    onIntent: () => {},
    ...props,
  };
  act(() => {
    root.render(<CollectionViewComponent context={makeContext()} props={base} />);
  });
  return host;
}

test("collection-view keeps a single create action when empty and preserves toolbar create when filled or filtered", () => {
  const emptyCreate = (
    <button type="button" data-testid="empty-create">
      Создать запись
    </button>
  );
  const emptyHost = renderWithCreateActions({
    data: { ...BASE_PROPS.data, rows: [], total: 0 },
    empty: { title: "Записей пока нет", testId: "list-empty", action: emptyCreate },
  });
  assert.equal(emptyHost.querySelector('[data-testid="toolbar-create"]'), null);
  assert.ok(emptyHost.querySelector('[data-testid="empty-create"]'));
  assert.equal(emptyHost.querySelector('[data-testid="view-selector"]'), null);

  const filledHost = renderWithCreateActions({
    data: BASE_PROPS.data,
    empty: { title: "Записей пока нет", testId: "list-empty", action: emptyCreate },
  });
  assert.ok(filledHost.querySelector('[data-testid="toolbar-create"]'));
  assert.equal(filledHost.querySelector('[data-testid="empty-create"]'), null);

  const filteredHost = renderWithCreateActions({
    data: { ...BASE_PROPS.data, rows: [], total: 0 },
    empty: { title: "Ничего не найдено", testId: "list-empty", reset: () => {} },
  });
  assert.ok(filteredHost.querySelector('[data-testid="toolbar-create"]'));
  assert.equal(filteredHost.querySelector('[data-testid="empty-create"]'), null);
});

function localizedBoardContext(): UiComponentContext {
  const op: UiComponentContext["operations"][number] = {
    name: "task.list",
    owner: "task",
    description: "List tasks",
    collection: {
      space: "tasks",
      label: "Tasks",
      columns: ["title", "status"],
      enumFields: ["status"],
      locales: {
        en: { "field-title": "Title", "field-status": "Status", "value-todo": "To do", "value-done": "Done" },
        ru: {
          "field-title": "Название",
          "field-status": "Статус",
          "value-todo": "К выполнению",
          "value-done": "Готово",
        },
      },
    },
  };
  return { ...makeContext(), operations: [op] };
}

const LOCALIZED_BOARD_PROPS: UiCollectionViewProps = {
  ...BASE_PROPS,
  allowed: ALL_ALLOWED,
  onIntent: () => {},
  fields: [
    { key: "title", label: "title", format: "text", sortable: true },
    { key: "status", label: "status", format: "text", sortable: true },
    { key: "id", label: "id", format: "text", sortable: true },
    { key: "version", label: "version", format: "text", sortable: true },
    { key: "createdAt", label: "createdAt", format: "text", sortable: true },
  ],
  data: {
    ...BASE_PROPS.data,
    operation: "task.list",
    rows: [
      { id: "t1", title: "One", status: "todo" },
      { id: "t2", title: "Two", status: "done" },
    ],
    total: 2,
    view: { display: "board", groupBy: "status", columns: ["title", "status"] },
  },
};

function labelOf(host: HTMLElement, field: string): string {
  return (host.querySelector(`[data-testid="inspector-col-${field}"]`)?.textContent ?? "").trim();
}

test("collection-view renders inline display switcher, mobile configure button, and localizes system fields and board groups", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<CollectionViewComponent context={localizedBoardContext()} props={LOCALIZED_BOARD_PROPS} />);
  });
  assert.ok(host.querySelector('[data-testid="view-display-switcher"]'));
  assert.ok(host.querySelector('[data-testid="view-tool-configure"]'));
  assert.equal(host.querySelector('[data-testid="view-tool-view"]'), null);
  const boardText = host.querySelector('[data-testid="collection-board"]')?.textContent ?? "";
  assert.ok(/To do|К выполнению/.test(boardText));
  assert.ok(!boardText.includes("todo"));
  act(() => {
    host.querySelector<HTMLButtonElement>('[data-testid="view-tool-columns"]')?.click();
  });
  assert.notEqual(labelOf(host, "id"), "id");
  assert.notEqual(labelOf(host, "version"), "version");
  assert.notEqual(labelOf(host, "createdAt"), "createdAt");
  const overlay = host.querySelector('[data-testid="view-inspector-overlay"]');
  assert.ok(overlay);
  assert.ok(overlay.className.includes("top-[var(--inspector-top,18rem)]"));
  assert.ok(overlay.className.includes("left-[var(--inspector-left,1rem)]"));
  assert.ok(overlay.className.includes("right-[var(--inspector-mobile-right,1rem)]"));
  assert.ok(overlay.className.includes("md:absolute"));
  assert.ok(overlay.className.includes("md:left-auto"));
  assert.ok(!overlay.className.includes("top-24"));
});

const BOARD_CARD_PROPS: UiCollectionViewProps = {
  ...LOCALIZED_BOARD_PROPS,
  data: {
    ...LOCALIZED_BOARD_PROPS.data,
    keyField: "shortId",
    titleField: "title",
    badgeColumns: ["priority"],
    rows: [
      {
        id: "t1",
        shortId: "TSK-001",
        title: "One",
        status: "todo",
        priority: "high",
        updatedAt: "2026-12-27T10:00:00Z",
      },
    ],
    total: 1,
    view: { display: "board", groupBy: "status", columns: ["shortId", "title", "status", "priority", "updatedAt"] },
  },
  fields: [
    { key: "shortId", label: "Code", format: "text", sortable: true },
    { key: "title", label: "Title", format: "text", sortable: true },
    { key: "status", label: "Status", format: "text", sortable: true },
    { key: "priority", label: "Priority", format: "text", sortable: true },
    { key: "updatedAt", label: "Updated", format: "text", sortable: true },
  ],
};

test("board cards render key copy button, enum badge, title, and updatedAt according to visible columns", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<CollectionViewComponent context={localizedBoardContext()} props={BOARD_CARD_PROPS} />);
  });
  const card = host.querySelector('[data-testid="board-card"]');
  assert.ok(card);
  assert.ok(card.querySelector('[data-testid="board-copy-key-TSK-001"]'));
  assert.ok(card.textContent.includes("high"));
  assert.ok(card.textContent.includes("One"));
  assert.ok(card.querySelector('[data-testid="board-card-field-updatedAt"]'));
  const colBtn = host.querySelector('[data-testid="view-tool-columns"]')?.textContent ?? "";
  assert.ok(/Card fields|Поля карточки/.test(colBtn));
  const summaryPanel = host.querySelector('[data-testid="board-summary-panel"]');
  assert.ok(summaryPanel);
  assert.ok(summaryPanel.classList.contains("lg:sticky"));
  assert.ok(summaryPanel.classList.contains("lg:top-4"));
  assert.ok(host.querySelector('[data-testid="board-summary-grouping"]')?.textContent.includes("Status"));
  assert.ok(host.querySelector('[data-testid="board-summary-on-card"]')?.textContent.includes("Updated"));
});

test("read-only board cards render their title while entity-row is unavailable", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  const context = { ...localizedBoardContext(), hasReactComponent: (id: string) => id === "ui.entity-row" };
  act(() => {
    root.render(<CollectionViewComponent context={context} props={{ ...BOARD_CARD_PROPS, allowed: [] }} />);
  });
  const card = host.querySelector('[data-testid="board-card"]');
  assert.ok(card);
  assert.ok([...card.querySelectorAll("span")].some((span) => span.textContent === "One"));
});
