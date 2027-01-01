import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiCollectionViewProps,
  UiCollectionProjectionItem,
  UiReadingTocItem,
  UiReactComponentProps,
} from "../packages/contracts/ui/src/index.ts";
import CollectionProjection from "../plugins/ui/collection-projection/src/browser.tsx";
import { createCollectionProjection } from "../plugins/ui/collection-projection/src/index.ts";
import ReadingContent from "../plugins/ui/reading-content/src/browser.tsx";
import ReadingPage from "../plugins/ui/reading-page/src/browser.tsx";
import { createReadingPage } from "../plugins/ui/reading-page/src/index.ts";
import ReadingRoute from "../plugins/ui/reading-route/src/browser.tsx";
import { createReadingRoute } from "../plugins/ui/reading-route/src/index.ts";
import { createReadingWorkspace } from "../plugins/ui/reading-workspace/src/index.ts";

type StubProps = {
  title?: string;
  description?: string;
  variant?: string;
  href?: string;
  "aria-current"?: string;
  "data-testid"?: string;
  children?: ReactNode;
  content?: ReactNode;
  text?: ReactNode;
  active?: boolean;
  toc?: readonly UiReadingTocItem[];
  source?: string;
  format?: string;
  items?: readonly object[];
  data?: UiCollectionViewProps["data"];
  fields?: UiCollectionViewProps["fields"];
  empty?: UiCollectionViewProps["empty"];
  rowControls?: UiCollectionViewProps["rowControls"];
};
type Stub = (props: StubProps) => ReactElement;
const str = (value: string | undefined): string => value ?? "";

const stubs: Record<string, Stub> = {
  "ui.badge": (p) => createElement("span", { "data-badge": "" }, p.children),
  "ui.button": (p) => {
    const Tag = p.href ? "a" : "button";
    return createElement(
      Tag,
      {
        ...(p.href ? { href: str(p.href) } : {}),
        "data-variant": str(p.variant),
        "aria-current": p["aria-current"],
        "data-testid": p["data-testid"],
      },
      p.children,
    );
  },
  "ui.card": (p) =>
    createElement(
      "section",
      { "data-card": "", "data-title": str(p.title) },
      createElement("h2", null, str(p.title)),
      p.description ? createElement("p", null, str(p.description)) : null,
      p.content,
    ),
  "ui.page-header": (p) => createElement("header", { "data-title": str(p.title), "data-variant": str(p.variant) }),
  "ui.navigation": (p) => createElement("button", { "data-nav": "", "data-active": String(Boolean(p.active)) }, p.text),
  "ui.reading-route": () => createElement("div", { "data-route": "" }),
  "ui.reading-content": (p) => {
    const toc = p.toc ?? [];
    return createElement(
      "div",
      { "data-reading-content": "", "data-source": str(p.source), "data-format": str(p.format) },
      p.children,
      toc.map((item) => createElement("a", { key: item.id, href: `#${item.id}` }, item.label)),
    );
  },
  "ui.collection-view": (p) =>
    createElement("div", {
      "data-collection": "",
      "data-total": String(p.data?.total ?? ""),
    }),
};

function renderWith<Props extends object>(Component: (p: UiReactComponentProps<Props>) => ReactElement, props: Props) {
  const calls: Record<string, StubProps[]> = {};
  const context: UiComponentContext = {
    instanceId: "reading-components",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => {
      throw new Error("No imperative renderer in fixture");
    },
    renderComponent: () => {
      throw new Error("No imperative renderer in fixture");
    },
    hasReactComponent: (id) => Object.hasOwn(stubs, id),
    component: (id) => (raw: object) => {
      const stub = stubs[id];
      if (!stub) throw new Error(`unexpected component ${id}`);
      const props = raw as StubProps;
      (calls[id] ??= []).push(props);
      return stub(props);
    },
  };
  const html = renderToStaticMarkup(createElement(Component, { context, props }));
  return { html, calls };
}

test("new reading and projection plugins publish component slots", async () => {
  const cases = [
    [createReadingRoute, "ui.reading-route"],
    [createReadingPage, "ui.reading-page"],
    [createReadingWorkspace, "ui.reading-workspace"],
    [createCollectionProjection, "ui.collection-projection"],
  ] as const;
  for (const [create, id] of cases) {
    let provided = 0;
    await create().setup({
      get: () => undefined,
      provide: (_token, value) => {
        expect(value).toMatchObject({ slot: "component", componentId: id, framework: "react" });
        provided += 1;
        return () => undefined;
      },
      effect: () => {
        throw new Error("Unexpected effect in slot fixture");
      },
      log: { log: () => undefined },
      withSpan: (_name, run) => Promise.resolve(run()),
      signal: new AbortController().signal,
    });
    expect(provided).toBe(1);
  }
});

test("ReadingRoute renders label, context line, kind badge and active link", () => {
  const { html } = renderWith(ReadingRoute, {
    items: [
      {
        id: "topic",
        label: "Topic",
        context: "Second line",
        kind: "topic",
        href: "#topic/topic",
        active: true,
      },
    ],
  });
  expect(html).toContain('data-testid="reading-route"');
  expect(html).toContain("Topic");
  expect(html).toContain("Second line");
  expect(html).toContain('data-badge=""');
  expect(html).toContain('href="#topic/topic"');
  expect(html).toContain('aria-current="location"');
});

test("ReadingPage renders named route, records, open record and reading content", () => {
  const route = [{ id: "base", label: "Base", context: "Root page" }];
  const records = [{ id: "r1", title: "Record One", context: "Record context", content: "Record body" }];
  const { html, calls } = renderWith(ReadingPage, {
    title: "Guide",
    route,
    records,
    openRecordId: "r1",
    source: "# Heading",
    format: "markdown",
  });
  expect(html).toContain('data-testid="reading-page"');
  expect(html).toContain('data-title="Guide"');
  expect(calls["ui.reading-route"]?.[0]?.items).toEqual(route);
  expect(html).toContain("Record One");
  expect(html).toContain("Record context");
  expect(html).toContain("Record body");
  expect(html).toContain('data-reading-content=""');
  expect(html).toContain('data-source="# Heading"');
  const children = renderWith(ReadingPage, {
    title: "Plain",
    children: createElement("p", null, "Child body"),
    toc: [{ id: "s1", label: "Section One" }],
  });
  expect(children.html).toContain("<p>Child body</p>");
  expect(children.calls["ui.reading-content"]?.[0]?.toc).toEqual([{ id: "s1", label: "Section One" }]);
});

test("ReadingContent keeps table of contents alongside supplied children", () => {
  const { html } = renderWith(ReadingContent, {
    toc: [{ id: "s1", label: "Section One" }],
    children: createElement("p", null, "Child body"),
  });
  expect(html).toContain("<p>Child body</p>");
  expect(html).toContain("Section One");
  expect(html).toContain('href="#s1"');
});

test("ReadingPage keeps record table of contents alongside supplied record content", () => {
  const toc = [{ id: "section-1", label: "Section One" }];
  const { html, calls } = renderWith(ReadingPage, {
    title: "Guide",
    records: [{ id: "r1", title: "Record One", content: createElement("p", null, "Record body"), toc }],
    openRecordId: "r1",
  });
  expect(html).toContain('data-open-record="r1"');
  expect(html).toContain("<p>Record body</p>");
  expect(html).toContain("Section One");
  expect(html).toContain('href="#section-1"');
  expect(calls["ui.reading-content"]?.[0]?.toc).toEqual(toc);
});

test("CollectionProjection passes rows, fields, routes and selection to CollectionView", () => {
  const selected: UiCollectionProjectionItem[] = [];
  const items = [
    { id: "alpha", label: "Alpha", description: "First file", values: { kind: "file" } },
    { id: "beta", label: "Beta", href: "#custom/beta" },
  ] as const;
  const { html, calls } = renderWith(CollectionProjection, {
    title: "Files",
    source: { entityKind: "page", id: "home" },
    items,
    fields: [{ key: "label", label: "Name" }],
    routes: { alpha: "#file/alpha" },
    empty: { title: "No files" },
    onSelect: (item: UiCollectionProjectionItem) => selected.push(item),
  });
  expect(html).toContain('data-testid="collection-projection"');
  expect(html).toContain('data-title="Files"');
  expect(html).toContain('data-total="2"');
  const view = calls["ui.collection-view"]?.[0];
  if (!view?.data) throw new Error("Missing projection data");
  expect(view.data.source).toEqual({ entityKind: "page", id: "home" });
  expect(view.fields).toMatchObject([{ key: "label", label: "Name", format: "text" }]);
  expect(view.empty).toEqual({ title: "No files" });
  expect(view.data.rows[0]).toMatchObject({
    id: "alpha",
    label: "Alpha",
    description: "First file",
    href: "#file/alpha",
  });
  expect(view.data.rows[1]).toMatchObject({ id: "beta", label: "Beta", href: "#custom/beta" });
  const [firstRow] = view.data.rows;
  if (!firstRow || !view.rowControls) throw new Error("Expected a row with controls");
  const controls = view.rowControls(firstRow);
  if (!controls?.onOpen) throw new Error("Expected an open action");
  expect(controls.href).toBe("#file/alpha");
  expect(controls.subtitle).toBe("First file");
  controls.onOpen();
  expect(selected).toEqual([items[0]]);
});

test("CollectionProjection reports a missing source instead of inventing an entity", () => {
  const { html } = renderWith(
    ({ context }) =>
      createElement(CollectionProjection, { context: { ...context, props: { items: [{ id: "x", label: "X" }] } } }),
    {},
  );
  expect(html).toContain("requires a source reference");
  expect(html).not.toContain("page:collection-projection");
});
