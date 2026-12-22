import { readFileSync } from "node:fs";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import { schema as directorySchema } from "../plugins/entity/directory/src/schema.ts";
import { schema as glossarySchema } from "../plugins/entity/glossary-term/src/schema.ts";
import { schema as ruleSchema } from "../plugins/entity/rule/src/schema.ts";
import { cardComponentLookup } from "./reading-card-ui.ts";

const dict = (lang: "en" | "ru") =>
  JSON.parse(readFileSync(`plugins/entity/glossary-term/locales/${lang}.json`, "utf8")) as Record<string, string>;
const schemaViewOf = (s: { fields: Record<string, unknown>; key: readonly string[]; relations: unknown }) => ({
  fields: Object.keys(s.fields),
  fieldRules: s.fields,
  key: s.key,
  relations: s.relations,
});
const listOp = (
  owner: string,
  label: string,
  titleField: string,
  extra?: Record<string, unknown>,
): OperationDescriptor => ({
  name: `${owner}.list`,
  owner,
  description: label,
  collection: {
    space: "Entities",
    label,
    columns: [titleField],
    schemaOperation: `${owner}.schema`,
    titleField,
    ...extra,
  },
});
const DETAIL = {
  operation: "glossary-term.get",
  idField: "id",
  inputField: "id",
  entityField: "entity",
  titleField: glossarySchema.titleField,
  outgoingField: "outgoing",
  incomingField: "incoming",
};
export const CARD_OPS: readonly OperationDescriptor[] = [
  listOp("glossary-term", "Глоссарий", glossarySchema.titleField, {
    summaryField: glossarySchema.summaryField,
    locales: { en: dict("en"), ru: dict("ru") },
    detail: DETAIL,
  }),
  { name: "glossary-term.get", owner: "glossary-term", description: "Get" },
  { name: "glossary-term.schema", owner: "glossary-term", description: "Schema" },
  { name: "glossary-term.relation.link", owner: "glossary-term", description: "Link" },
  listOp("rule", "Правила", ruleSchema.titleField),
  { name: "rule.schema", owner: "rule", description: "Rule schema" },
  listOp("directory", "Каталоги", directorySchema.titleField),
  { name: "directory.schema", owner: "directory", description: "Dir schema" },
  { name: "graph.read", owner: "graph-operations", description: "Read" },
];
const mkPage = (pageId: string, prefix: string, arity?: number) => ({
  pageId,
  href: `#${prefix}`,
  page: { id: pageId, title: pageId, route: arity ? { prefix, arity } : { prefix }, nodes: [] },
});
export const CARD_PAGES = [
  mkPage("glossary", "glossary"),
  mkPage("collection", "collection", 2),
  mkPage("object", "collection", 3),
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
  definition: "Минимальное ядро по RULE-0003 в каталоге packages/kernel (см. NOPE-999).",
  status: "active",
  context: "Архитектура",
  ambiguous: "Плагин",
};
const GRAPH_NODES = [
  ...Array.from({ length: 5 }, (_, i) => ({
    kind: "node",
    value: {
      id: `rule-0-d-${String(i)}`,
      entityType: "rule",
      version: 1,
      identifier: `RULE-9${String(i)}`,
      statement: "Other",
      rationale: "See RULE-0003",
    },
  })),
  {
    kind: "node",
    value: {
      id: "rule-3",
      entityType: "rule",
      version: 1,
      identifier: "RULE-0003",
      statement: "Microkernel rule",
      rationale: "Core",
    },
  },
  { kind: "node", value: { id: "dir-kernel", entityType: "directory", version: 1, path: "packages/kernel" } },
  {
    kind: "node",
    value: {
      id: CARD_ENTITY.id,
      entityType: "glossary-term",
      version: 2,
      identifier: "microkernel",
      name: "Микроядро",
      definition: CARD_ENTITY.definition,
    },
  },
];
const REPLIES: Readonly<Record<string, unknown>> = {
  "glossary-term.get": { entity: CARD_ENTITY, outgoing: [], incoming: [] },
  "glossary-term.schema": schemaViewOf(glossarySchema),
  "rule.schema": schemaViewOf(ruleSchema),
  "directory.schema": schemaViewOf(directorySchema),
  "glossary-term.list": {
    items: [
      { id: "gt-1", name: "Плагин" },
      { id: "gt-2", name: "Контракт" },
    ],
  },
  "graph.read": { items: GRAPH_NODES },
};
export function makeCardCtx(
  route: readonly string[],
  override?: (opName: string, input: unknown) => Promise<unknown> | undefined,
  extraOps: readonly OperationDescriptor[] = [],
): UiComponentContext {
  return {
    instanceId: "obj-test",
    componentId: "view.object",
    route,
    pages: CARD_PAGES,
    signal: new AbortController().signal,
    component: cardComponentLookup(),
    operations: [...CARD_OPS, ...extraOps],
    invoke: (opName, input) => override?.(opName, input) ?? Promise.resolve(REPLIES[opName] ?? { items: [] }),
    props: { statusField: "status", collections: { "glossary-term.list": { navigation: { pageId: "glossary" } } } },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
  };
}
