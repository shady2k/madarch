import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");

function makeStubs(): Record<string, (p: Record<string, unknown>) => unknown> {
  return {
    "ui.page-header": (p) =>
      createElement("header", null, str(p.title), (p.metadata ?? p.badge) as never, p.actions as never),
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
    "ui.card": (p) => createElement("div", { "data-card": str(p.title) }, p.content as never),
    "ui.form": (p) => createElement("form", null, p.children as never),
    "ui.alert": (p) => createElement("div", { role: "alert" }, str(p.children)),
    "ui.field-label": (p) => createElement("label", null, p.children as never),
    "ui.form-actions": (p) => createElement("div", { className: "ui-form-actions" }, p.children as never),
    "ui.form-layout": (p) => createElement("div", { className: "ui-form-layout" }, p.children as never),
    "ui.form-field": (p) => createElement("div", { className: "ui-form-field" }, p.children as never),
    "ui.input": (p) => createElement("input", { value: str(p.value), readOnly: true }),
    "ui.textarea": (p) => createElement("textarea", { defaultValue: str(p.value), readOnly: true }),
  };
}

function makeCtx(ops: OperationDescriptor[], handler: (name: string) => Promise<unknown>): UiComponentContext {
  const stubs = makeStubs();
  return {
    instanceId: "obj-1",
    componentId: "page.object",
    operations: ops,
    activeTarget: { kind: "object", ref: { entityKind: "item", id: "i1" } },
    signal: new AbortController().signal,
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    invoke: (name) => handler(name),
    hasReactComponent: (id) => Object.hasOwn(stubs, id),
    component: ((id: string) => stubs[id]) as UiComponentContext["component"],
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

function mockHandler(overlay: unknown, calls?: string[]) {
  return (name: string): Promise<unknown> => {
    calls?.push(name);
    if (name === "item.schema") return Promise.resolve(RAW_SCHEMA);
    if (name === "item.get") return Promise.resolve(RAW_ENTITY);
    if (name === "workspace.translation-settings") return Promise.resolve(SETTINGS);
    if (name === "item.translation.read") return Promise.resolve(overlay);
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
  const operations = makeOps()
    .filter(({ name }) => name !== "item.schema" && name !== "item.get")
    .map((operation) => (operation.name === "item.list" ? { ...operation, entityType: "item" } : operation));
  const fallback = mockHandler({});
  const calls: string[] = [];
  const context = makeCtx(operations, (name) => {
    calls.push(name);
    if (name === "graph.types") return Promise.resolve({ schema: RAW_SCHEMA });
    if (name === "graph.show") return Promise.resolve({ status: "found", id: "i1", fields: RAW_ENTITY });
    if (name === "graph.neighbors") return Promise.resolve({ status: "found", items: [] });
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
