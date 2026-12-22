import { readFileSync } from "node:fs";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import { schema as glossarySchema } from "../plugins/entity/glossary-term/src/schema.ts";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import { PRODUCT_MANAGEMENT_PRESET as PM } from "../plugins/preset/product-management/src/index.ts";
import AlertPlugin from "../plugins/ui/alert/src/browser.tsx";
import BadgePlugin from "../plugins/ui/badge/src/browser.tsx";
import BreadcrumbPlugin from "../plugins/ui/breadcrumb/src/browser.tsx";
import ButtonPlugin from "../plugins/ui/button/src/browser.tsx";
import CardPlugin from "../plugins/ui/card/src/browser.tsx";
import ChoiceMenuPlugin from "../plugins/ui/choice-menu/src/browser.tsx";
import DefinitionListPlugin from "../plugins/ui/definition-list/src/browser.tsx";
import DisclosurePlugin from "../plugins/ui/disclosure/src/browser.tsx";
import FormPlugin from "../plugins/ui/form/src/browser.tsx";
import IconPlugin from "../plugins/ui/icon/src/browser.tsx";
import InputPlugin from "../plugins/ui/input/src/browser.tsx";
import PageHeaderPlugin from "../plugins/ui/page-header/src/browser.tsx";
import TabsPlugin from "../plugins/ui/tabs/src/browser.tsx";
import TextareaPlugin from "../plugins/ui/textarea/src/browser.tsx";
import RelationsView from "../plugins/view/relations/src/browser.tsx";

const UI = [
  ["ui.alert", AlertPlugin],
  ["ui.badge", BadgePlugin],
  ["ui.breadcrumb", BreadcrumbPlugin],
  ["ui.button", ButtonPlugin],
  ["ui.card", CardPlugin],
  ["ui.choice-menu", ChoiceMenuPlugin],
  ["ui.definition-list", DefinitionListPlugin],
  ["ui.disclosure", DisclosurePlugin],
  ["ui.field-label", FormPlugin],
  ["ui.form", FormPlugin],
  ["ui.icon", IconPlugin],
  ["ui.input", InputPlugin],
  ["ui.page-header", PageHeaderPlugin],
  ["ui.tabs", TabsPlugin],
  ["ui.textarea", TextareaPlugin],
  ["view.relations", RelationsView],
] as const;

const dict = (lang: "en" | "ru") =>
  JSON.parse(readFileSync(`plugins/entity/glossary-term/locales/${lang}.json`, "utf8")) as Record<string, string>;

const DETAIL = {
  operation: "glossary-term.get",
  idField: "id",
  inputField: "id",
  entityField: "entity",
  titleField: "title",
  outgoingField: "outgoing",
  incomingField: "incoming",
};

export const CARD_OPS: readonly OperationDescriptor[] = [
  {
    name: "glossary-term.list",
    owner: "glossary-term",
    description: "Glossary",
    collection: {
      space: "Entities",
      label: "Глоссарий",
      columns: ["name"],
      schemaOperation: "glossary-term.schema",
      titleField: glossarySchema.titleField,
      summaryField: glossarySchema.summaryField,
      locales: { en: dict("en"), ru: dict("ru") },
      detail: DETAIL,
    },
  },
  { name: "glossary-term.get", owner: "glossary-term", description: "Get" },
  { name: "glossary-term.schema", owner: "glossary-term", description: "Schema" },
  { name: "glossary-term.relation.link", owner: "glossary-term", description: "Link" },
  {
    name: "adr.list",
    owner: "adr",
    description: "ADR",
    collection: { space: "Entities", label: "ADR", columns: ["title"] },
  },
  {
    name: "directory.list",
    owner: "directory",
    description: "Dir",
    collection: { space: "Entities", label: "Каталоги", columns: ["path"] },
  },
  { name: "graph.search", owner: "graph-operations", description: "Search" },
  { name: "graph.show", owner: "graph-operations", description: "Show" },
];

export const CARD_PAGES = [
  {
    pageId: "glossary",
    href: "#glossary",
    page: { id: "glossary", title: "Глоссарий", route: { prefix: "glossary" }, nodes: [] },
  },
];

export const CARD_ENTITY = {
  id: "gt-019f-long-microkernel-id",
  entityType: "glossary-term",
  version: 2,
  createdAt: "2026-12-20T10:00:00Z",
  updatedAt: "2026-12-22T15:00:00Z",
  updatedBy: "local",
  identifier: "microkernel",
  name: "Микроядро",
  title: "Микроядро",
  synonyms: ["ядро", "kernel"],
  definition: "Минимальное ядро по ADR-0003 в каталоге packages/kernel (см. NOPE-999).",
  status: "active",
  context: "Архитектура",
  ambiguous: "Плагин",
};

const REPLIES: Readonly<Record<string, unknown>> = {
  "glossary-term.get": { entity: CARD_ENTITY, outgoing: [], incoming: [] },
  "glossary-term.schema": {
    fields: Object.keys(glossarySchema.fields),
    fieldRules: glossarySchema.fields,
    key: glossarySchema.key,
    relations: glossarySchema.relations,
  },
  "glossary-term.list": {
    items: [
      { id: "gt-1", name: "Плагин" },
      { id: "gt-2", name: "Контракт" },
    ],
  },
};

const SEARCH: Readonly<Record<string, unknown>> = {
  "ADR-0003": {
    items: [
      { id: "adr-3", type: "adr", title: "Microkernel ADR" },
      { id: CARD_ENTITY.id, type: "glossary-term", title: "Микроядро" },
    ],
  },
  "packages/kernel": { items: [{ id: "dir-kernel", type: "directory", title: "packages/kernel" }] },
};

const SHOW: Readonly<Record<string, unknown>> = {
  "adr-3": { status: "found", fields: { id: "adr-3", identifier: "ADR-0003", title: "Microkernel ADR" } },
};

function makeInvoke(opName: string, input: unknown): Promise<unknown> {
  if (opName in REPLIES) return Promise.resolve(REPLIES[opName]);
  const req = (input ?? {}) as { query?: string; id?: string };
  const handlers: Readonly<Record<string, () => unknown>> = {
    "graph.search": () => SEARCH[req.query ?? ""] ?? { items: [] },
    "graph.show": () => SHOW[req.id ?? ""] ?? { status: "unknown" },
  };
  return Promise.resolve(handlers[opName]?.() ?? { items: [] });
}

export function makeCardCtx(route: readonly string[]): UiComponentContext {
  const reg = createComponentLookup(
    new Map(UI.map(([name, render]) => [name, { render: render as UiReactComponent, framework: "react" as const }])),
  );
  return {
    instanceId: "obj-test",
    componentId: "view.object",
    route,
    pages: CARD_PAGES,
    signal: new AbortController().signal,
    component: reg,
    operations: CARD_OPS,
    invoke: makeInvoke,
    props: { statusField: "status", collections: PM.views.catalog.collections },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}
