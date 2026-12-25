import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import CollectionProjection from "../plugins/ui/collection-projection/src/browser.tsx";
import { createCollectionProjection } from "../plugins/ui/collection-projection/src/index.ts";
import ReadingContent from "../plugins/ui/reading-content/src/browser.tsx";
import ReadingPage from "../plugins/ui/reading-page/src/browser.tsx";
import { createReadingPage } from "../plugins/ui/reading-page/src/index.ts";
import ReadingRoute from "../plugins/ui/reading-route/src/browser.tsx";
import { createReadingRoute } from "../plugins/ui/reading-route/src/index.ts";
import { createReadingWorkspace } from "../plugins/ui/reading-workspace/src/index.ts";

type Stub = (props: Record<string, unknown>) => ReactElement;
const str = (value: unknown): string => (typeof value === "string" ? value : "");

const stubs: Record<string, Stub> = {
  "ui.badge": (p) => createElement("span", { "data-badge": "" }, p.children as ReactNode),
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
      p.children as ReactNode,
    );
  },
  "ui.card": (p) =>
    createElement(
      "section",
      { "data-card": "", "data-title": str(p.title) },
      createElement("h2", null, str(p.title)),
      p.description ? createElement("p", null, str(p.description)) : null,
      p.content as ReactNode,
    ),
  "ui.page-header": (p) => createElement("header", { "data-title": str(p.title), "data-variant": str(p.variant) }),
  "ui.navigation": (p) =>
    createElement("button", { "data-nav": "", "data-active": String(Boolean(p.active)) }, p.text as ReactNode),
  "ui.reading-route": () => createElement("div", { "data-route": "" }),
  "ui.reading-content": (p) => {
    const toc = (p.toc ?? []) as { id: string; label: string }[];
    return createElement(
      "div",
      { "data-reading-content": "", "data-source": str(p.source), "data-format": str(p.format) },
      p.children as ReactNode,
      toc.map((item) => createElement("a", { key: item.id, href: `#${item.id}` }, item.label)),
    );
  },
  "ui.collection-view": (p) =>
    createElement("div", {
      "data-collection": "",
      "data-total": String((p.data as { total?: number } | undefined)?.total ?? ""),
    }),
};

function renderWith(Component: (p: never) => ReactNode, props: unknown, extraStubs: Record<string, Stub> = {}) {
  const calls: Record<string, Record<string, unknown>[]> = {};
  const all = { ...stubs, ...extraStubs };
  const wrapped: Record<string, Stub> = {};
  for (const [id, stub] of Object.entries(all)) {
    calls[id] = [];
    wrapped[id] = (p) => {
      calls[id]?.push(p);
      return stub(p);
    };
  }
  const context = {
    instanceId: "reading-components",
    componentId: "test",
    operations: [],
    invoke: () => Promise.resolve({}),
    signal: new AbortController().signal,
    renderBlock: () => null,
    renderComponent: () => Promise.resolve(null),
    hasReactComponent: (id: string) => Object.hasOwn(wrapped, id),
    component: (id: string) => {
      const stub = wrapped[id];
      if (!stub) throw new Error(`unexpected component ${id}`);
      return stub;
    },
  } as unknown as UiComponentContext;
  const html = renderToStaticMarkup(createElement(Component as never, { context, props } as never));
  return { html, calls };
}

test("new reading and projection plugins publish component slots", () => {
  const cases = [
    [createReadingRoute, "ui.reading-route"],
    [createReadingPage, "ui.reading-page"],
    [createReadingWorkspace, "ui.reading-workspace"],
    [createCollectionProjection, "ui.collection-projection"],
  ] as const;
  for (const [create, id] of cases) {
    let provided: unknown;
    void create().setup({
      provide: (_tok: unknown, val: unknown) => {
        provided = val;
      },
    } as never);
    expect(provided).toMatchObject({ slot: "component", componentId: id, framework: "react" });
  }
});

test("ReadingRoute renders label, context line, kind badge and active link", () => {
  const { html } = renderWith(ReadingRoute as never, {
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
  const { html, calls } = renderWith(ReadingPage as never, {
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
  const children = renderWith(ReadingPage as never, {
    title: "Plain",
    children: createElement("p", null, "Child body"),
    toc: [{ id: "s1", label: "Section One" }],
  });
  expect(children.html).toContain("<p>Child body</p>");
  expect(children.calls["ui.reading-content"]?.[0]?.toc).toEqual([{ id: "s1", label: "Section One" }]);
});

test("ReadingContent keeps table of contents alongside supplied children", () => {
  const { html } = renderWith(ReadingContent as never, {
    toc: [{ id: "s1", label: "Section One" }],
    children: createElement("p", null, "Child body"),
  });
  expect(html).toContain("<p>Child body</p>");
  expect(html).toContain("Section One");
  expect(html).toContain('href="#s1"');
});

test("ReadingPage keeps record table of contents alongside supplied record content", () => {
  const toc = [{ id: "section-1", label: "Section One" }];
  const { html, calls } = renderWith(ReadingPage as never, {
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
  const selected: unknown[] = [];
  const items = [
    { id: "alpha", label: "Alpha", description: "First file", values: { kind: "file" } },
    { id: "beta", label: "Beta", href: "#custom/beta" },
  ];
  const { html, calls } = renderWith(CollectionProjection as never, {
    title: "Files",
    source: { entityKind: "page", id: "home" },
    items,
    fields: [{ key: "label", label: "Name" }],
    routes: { alpha: "#file/alpha" },
    empty: { title: "No files" },
    onSelect: (item: unknown) => selected.push(item),
  });
  expect(html).toContain('data-testid="collection-projection"');
  expect(html).toContain('data-title="Files"');
  expect(html).toContain('data-total="2"');
  const view = calls["ui.collection-view"]?.[0] as {
    data: { source: unknown; rows: { id: string; href?: string; description?: string }[] };
    fields: { key: string; label: string }[];
    empty?: unknown;
    rowControls: (row: unknown) => { href?: string; subtitle?: string; onOpen?: () => void } | undefined;
  };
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
  const controls = view.rowControls(view.data.rows[0]);
  expect(controls?.href).toBe("#file/alpha");
  expect(controls?.subtitle).toBe("First file");
  controls?.onOpen?.();
  expect(selected).toEqual([items[0]]);
});

test("CollectionProjection reports a missing source instead of inventing an entity", () => {
  const { html } = renderWith(CollectionProjection as never, { items: [{ id: "x", label: "X" }] });
  expect(html).toContain("requires a source reference");
  expect(html).not.toContain("page:collection-projection");
});
