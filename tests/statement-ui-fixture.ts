import type { UiComponentContext, UiReactComponent } from "../packages/contracts/ui/src/index.ts";
import statementEn from "../plugins/entity/statement/locales/en.json";
import statementRu from "../plugins/entity/statement/locales/ru.json";
import { PRODUCT_MANAGEMENT_PRESET } from "../plugins/preset/product-management/src/index.ts";
import { createComponentLookup } from "../plugins/interface/web/src/react-registry.tsx";
import Evidence from "../plugins/ui/evidence-panel/src/browser.tsx";
import StatementLink from "../plugins/ui/statement-link/src/browser.tsx";
import DefinitionList from "../plugins/ui/definition-list/src/browser.tsx";
import PageHeader from "../plugins/ui/page-header/src/browser.tsx";
import Sheet from "../plugins/ui/sheet/src/browser.tsx";
import Button from "../plugins/ui/button/src/browser.tsx";
import Icon from "../plugins/ui/icon/src/browser.tsx";
import FileCard from "../plugins/ui/file-card/src/browser.tsx";
import Card from "../plugins/ui/card/src/browser.tsx";

const registry: Record<string, UiReactComponent> = {
  "ui.evidence-panel": Evidence,
  "ui.statement-link": StatementLink,
  "ui.definition-list": DefinitionList,
  "ui.page-header": PageHeader,
  "ui.sheet": Sheet,
  "ui.button": Button,
  "ui.icon": Icon,
  "ui.card": Card,
  "ui.file-card": FileCard,
};
export const source = {
  relationType: "grounded-in",
  toId: "file-1",
  note: "1, 63, 90–96",
  evidence: {
    path: "packages/kernel/src/composition.ts",
    lineStart: 1,
    lineEnd: 96,
    commitSha: "ccc39c917",
    verifiedAt: "2026-12-20T00:00:00Z",
  },
};
const second = { relationType: "grounded-in", toId: "file-2", evidence: { path: "gates/policy.ts", lineStart: 41 } };
const restricted = { redacted: true, status: "restricted", toId: "hidden-id", evidence: { path: "hidden-path" } };
const row = (id: string, text: string, outgoing: unknown[], extra = {}) => ({
  entity: {
    id,
    text,
    name: id,
    page: "home",
    section: "kernel",
    acceptance: "accepted",
    availability: "available",
    support: "supported",
    freshness: "stale",
    staleReason: "Source changed",
    language: "en",
    version: 1,
    author: "fixture",
    ...extra,
  },
  outgoing,
});
const operations: UiComponentContext["operations"] = [
  ...[
    "statement.page",
    "statement.dependents",
    "statement.get",
    "file.get",
    "source.excerpt",
    "open-question.list",
    "adr.list",
  ].map((name) => ({
    name,
    owner: "test",
    description: name,
  })),
  {
    name: "statement.list",
    owner: "statement",
    description: "Statements",
    collection: {
      space: "Entities",
      label: "Statements",
      columns: ["name"],
      schemaOperation: "statement.schema",
      locales: { en: statementEn, ru: statementRu },
    },
  },
  {
    name: "file.list",
    owner: "file",
    description: "Files",
    collection: {
      space: "Code",
      label: "Files",
      columns: ["title"],
      detail: { operation: "file.get", inputField: "id", idField: "id", entityField: "entity" },
    },
  },
];
function respond(name: string, input: unknown, data: ReturnType<typeof row>[]): Promise<unknown> {
  if (name === "file.get") return Promise.resolve({ entity: { title: "Authorized file" } });
  if (name === "source.excerpt")
    return Promise.resolve({
      path: source.evidence.path,
      lines: [1, 63],
      content: "import fixture\nregister fixture",
      commitSha: "ccc39c917",
      digest: "digest",
    });
  if (name === "statement.get")
    return Promise.resolve(data.find(({ entity }) => entity.id === (input as { id: string }).id));
  if (name === "adr.list") return Promise.resolve({ items: [{ id: "adr-from-graph", title: "Plugin registration" }] });
  if (name === "open-question.list") return Promise.resolve({ items: [] });
  const items = name === "statement.dependents" ? data.slice(2) : data;
  return Promise.resolve({ items: items.map((item) => ({ ...item, outgoing: [] })) });
}
export function setup() {
  const calls: [string, unknown][] = [];
  const data = [
    row("register", "Kernel registers plugins via Cordis", [source, restricted]),
    row("why", "Why Cordis?", [], { availability: "missing", support: "unknown", acceptance: "proposed" }),
    row("gate", "Cordis import policy", [second]),
  ];
  const context: UiComponentContext = {
    instanceId: "test",
    componentId: "view.home",
    signal: new AbortController().signal,
    component: createComponentLookup(
      new Map(Object.entries(registry).map(([id, render]) => [id, { render, framework: "react" }])),
    ),
    operations,
    invoke: (name, input) => {
      calls.push([name, input]);
      return respond(name, input, data);
    },
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    props: { evidencePanel: PRODUCT_MANAGEMENT_PRESET.views.evidencePanel },
  };
  return { context, calls };
}
