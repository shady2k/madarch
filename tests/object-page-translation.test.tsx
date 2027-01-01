import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { loadObjectModel } from "../plugins/page/object/src/model.ts";
import { TitleRegion } from "../plugins/page/object/src/regions.tsx";
import { TranslationEditForm } from "../plugins/page/object/src/translation-edit.tsx";
import { loadObjectTranslation, sha256Hex } from "../plugins/page/object/src/translation.ts";

const op = (name: string, owner: string, extra?: Partial<OperationDescriptor>): OperationDescriptor => ({
  name,
  owner,
  description: name,
  ...extra,
});

function makeOps(withWrite = false): OperationDescriptor[] {
  const detail = { operation: "item.get", idField: "id", inputField: "id" };
  const collection = { space: "work", label: "Items", columns: ["title"], schemaOperation: "item.schema", detail };
  const ops = [
    op("workspace.translation-settings", "workspace"),
    op("item.list", "item", { entityKind: "item", objectRole: "rows", collection }),
    op("item.schema", "item", { entityKind: "item" }),
    op("item.get", "item", { entityKind: "item" }),
    op("item.translation.read", "item"),
  ];
  return withWrite ? [...ops, op("item.translation.write", "item")] : ops;
}

type StubProps = {
  title?: ReactNode;
  metadata?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  variant?: string;
  type?: string;
  testId?: string;
  value?: string;
  full?: string;
  iconOnly?: boolean;
  content?: ReactNode;
};
const str = (v: ReactNode) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

function makeStubs(): Record<string, (p: StubProps) => ReactElement> {
  return {
    "ui.page-header": (p) => createElement("header", null, str(p.title), p.metadata ?? p.badge, p.actions),
    "ui.breadcrumb": () => createElement("nav", null, "bc"),
    "ui.provenance-badge": () => createElement("span", { "data-prov": "1" }),
    "ui.badge": (p) => createElement("span", { "data-badge": str(p.variant) }, str(p.children)),
    "ui.button": (p) => createElement("button", { type: str(p.type) || "button" }, str(p.children)),
    "ui.copy-key": (p) => {
      const button = createElement("button", {
        type: "button",
        "data-testid": p.testId ?? `copy-key-${str(p.value)}`,
        "data-copy": p.full ?? p.value,
      });
      return p.iconOnly ? button : createElement("span", null, str(p.value), button);
    },
    "ui.card": (p) => createElement("div", { "data-card": str(p.title) }, p.content),
    "ui.form": (p) => createElement("form", null, p.children),
    "ui.alert": (p) => createElement("div", { role: "alert" }, str(p.children)),
    "ui.field-label": (p) => createElement("label", null, p.children),
    "ui.form-actions": (p) => createElement("div", { className: "ui-form-actions" }, p.children),
    "ui.form-layout": (p) => createElement("div", { className: "ui-form-layout" }, p.children),
    "ui.form-field": (p) => createElement("div", { className: "ui-form-field" }, p.children),
    "ui.input": (p) => createElement("input", { value: str(p.value), readOnly: true }),
    "ui.textarea": (p) => createElement("textarea", { defaultValue: str(p.value), readOnly: true }),
  };
}

function makeCtx(ops: OperationDescriptor[], handler: UiComponentContext["invoke"]): UiComponentContext {
  const stubs = makeStubs();
  return {
    instanceId: "obj-1",
    componentId: "page.object",
    operations: ops,
    activeTarget: { kind: "object", ref: { entityKind: "item", id: "i1" } },
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    invoke: handler,
    hasReactComponent: (id) => Object.hasOwn(stubs, id),
    component: (id: string) => (props: object) => stubs[id]?.(props as StubProps) ?? null,
  };
}

const RAW_SCHEMA = {
  entityType: "item",
  kind: "item",
  titleField: "title",
  translatableFields: ["title", "summary"],
  fields: { title: { type: "string", role: "title" }, summary: { type: "string", role: "body" } },
};
const RAW_ENTITY = { id: "i1", entityType: "item", version: 2, title: "Hello world", summary: "English description" };
const SETTINGS = { contentLanguage: "en", translationLanguages: ["ru"] };

const fieldEntry = (value: string, sourceDigest: string, status: "fresh" | "stale", origin: "ai" | "manual") => ({
  lang: "ru",
  value,
  sourceVersion: 2,
  sourceDigest,
  status,
  origin,
  updatedAt: "2026-12-23T00:00:00Z",
  sourceLang: "en",
});

type OverlayFixture = {
  entityId?: string;
  lang?: string;
  revision?: number;
  fields?: Record<string, ReturnType<typeof fieldEntry>>;
};
function mockHandler(overlay: OverlayFixture | undefined, calls?: string[]) {
  const replies = {
    "item.schema": RAW_SCHEMA,
    "item.get": RAW_ENTITY,
    "workspace.translation-settings": SETTINGS,
    "item.translation.read": overlay,
  };
  const byName = new Map(Object.entries(replies));
  return (name: string) => {
    calls?.push(name);
    if (byName.has(name)) return Promise.resolve(byName.get(name));
    return Promise.reject(new Error(`unexpected ${name}`));
  };
}

test("applies fresh overlay while keeping rawEntity in contentLanguage", async () => {
  const [dTitle, dSum] = await Promise.all([sha256Hex(RAW_ENTITY.title), sha256Hex(RAW_ENTITY.summary)]);
  const overlay = {
    entityId: "i1",
    lang: "ru",
    revision: 3,
    fields: {
      title: fieldEntry("Привет мир", dTitle, "fresh", "ai"),
      summary: fieldEntry("Русское описание", dSum, "fresh", "manual"),
    },
  };
  const ctx = makeCtx(makeOps(), mockHandler(overlay));
  const loaded = await loadObjectModel(ctx, { entityKind: "item", id: "i1" }, ctx.signal, "ru");
  expect(loaded.translation.status).toBe("fresh");
  expect(loaded.translation.overlayRevision).toBe(3);
  expect(loaded.model.title).toBe("Привет мир");
  expect(loaded.rawEntity["title"]).toBe("Hello world");
  const noop = () => {};
  const actions = {
    loaded,
    canEdit: false,
    canEditObject: false,
    canWriteTranslation: false,
    editing: false,
    onToggleEdit: noop,
    onCloseEdit: noop,
    onChanged: noop,
  };
  const html = renderToStaticMarkup(
    createElement(TitleRegion, { context: ctx, model: loaded.model, binding: loaded.binding, actions }),
  );
  expect(html).toContain('data-badge="neutral"');
});

test("falls back to original on stale digest or stale status", async () => {
  const dTitle = await sha256Hex(RAW_ENTITY.title);
  const overlay = {
    entityId: "i1",
    lang: "ru",
    revision: 1,
    fields: {
      title: fieldEntry("Старый заголовок", "0".repeat(64), "fresh", "ai"),
      summary: fieldEntry("Помеченный устаревшим", dTitle, "stale", "ai"),
    },
  };
  const ctx = makeCtx(makeOps(), mockHandler(overlay));
  const res = await loadObjectTranslation(ctx, "item", "i1", RAW_ENTITY, RAW_SCHEMA, "ru", ctx.signal);
  expect(res.translation.status).toBe("stale");
  expect(res.translation.staleFields).toEqual(["title", "summary"]);
  expect(res.displayEntity["title"]).toBe("Hello world");
  expect(res.displayEntity["summary"]).toBe("English description");
});

test("skips overlay read when language equals contentLanguage or is disabled", async () => {
  const calls: string[] = [];
  const ctx = makeCtx(makeOps(), mockHandler(undefined, calls));
  const same = await loadObjectTranslation(ctx, "item", "i1", RAW_ENTITY, RAW_SCHEMA, "en", ctx.signal);
  expect(same.translation.status).toBe("none");
  const disabled = await loadObjectTranslation(ctx, "item", "i1", RAW_ENTITY, RAW_SCHEMA, "de", ctx.signal);
  expect(disabled.translation.status).toBe("disabled");
  expect(disabled.displayEntity["title"]).toBe("Hello world");
  expect(calls).not.toContain("item.translation.read");
});

test("renders manual translation edit form with original hints", async () => {
  const ctx = makeCtx(makeOps(true), mockHandler(undefined));
  const loaded = await loadObjectModel(ctx, { entityKind: "item", id: "i1" }, ctx.signal, "ru");
  expect(loaded.translation.status).toBe("missing");
  const html = renderToStaticMarkup(createElement(TranslationEditForm, { context: ctx, loaded, onSaved: () => {} }));
  expect(html).toContain("data-card=");
  expect(html).toContain("Hello world");
  expect(html).toContain("English description");
});

test("registered object cards use graph reads and retain their edit version", async () => {
  const byName = new Map(makeOps().map((entry) => [entry.name, entry]));
  byName.delete("item.schema");
  byName.delete("item.get");
  const list = byName.get("item.list");
  expect(list).toBeDefined();
  if (!list) throw new Error("Missing item list fixture");
  byName.set(list.name, { ...list, entityType: "item" });
  const operations = [...byName.values()];
  const fallback = mockHandler({});
  const calls: string[] = [];
  const context = makeCtx(operations, (name) => {
    calls.push(name);
    if (name === graphOperation.types.name) return Promise.resolve({ schema: RAW_SCHEMA });
    if (name === graphOperation.show.name) return Promise.resolve({ status: "found", id: "i1", fields: RAW_ENTITY });
    if (name === graphOperation.neighbors.name) return Promise.resolve({ status: "found", items: [] });
    return fallback(name);
  });
  const loaded = await loadObjectModel(context, { entityKind: "item", id: "i1" }, context.signal);
  expect(loaded.model.revision).toBe(RAW_ENTITY.version);
  expect(calls).toContain("graph.show");
  expect(calls).toContain("graph.neighbors");
  expect(calls).toContain("graph.types");
  expect(calls).not.toContain("item.schema");
  expect(calls).not.toContain("item.get");
});
