import { expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization, localization, type Dictionaries } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext, UiDisclosureProps, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { runI18n } from "../gates/i18n.ts";
import { CardEvidence } from "../plugins/page/object/src/fragment-inspector.tsx";
import { loadObjectModel } from "../plugins/page/object/src/model.ts";

function withLocale(lang: "ru" | "en", run: () => void | Promise<void>): Promise<void> {
  const prev = localization();
  installLocalization({
    language: () => lang,
    languages: () => ["ru", "en"],
    select: () => {},
    subscribe: () => () => {},
    translate: (_ns: string, dicts: Dictionaries, key: string, params?: Readonly<Record<string, string | number>>) => {
      const tpl = dicts[lang]?.[key] ?? dicts.en?.[key] ?? key;
      return Object.entries(params ?? {}).reduce((acc, [k, v]) => acc.replaceAll(`{{${k}}}`, String(v)), tpl);
    },
  });
  return Promise.resolve(run()).finally(() => {
    installLocalization(prev);
  });
}

const TEST_OPERATIONS: UiComponentContext["operations"] = [
  {
    name: "quote.list",
    owner: "quote",
    description: "Quotes",
    entityType: "quote",
    entityKind: "doc.quote",
    collection: {
      space: "Entities",
      label: "Quotes",
      columns: ["title"],
      detail: { operation: "quote.get", inputField: "id", entityField: "entity", idField: "id" },
    },
  },
  {
    name: "requirement.list",
    owner: "requirement",
    description: "Requirements",
    entityType: "requirement",
    entityKind: "doc.requirement",
    collection: {
      space: "Entities",
      label: "Requirements",
      columns: ["title"],
      locales: {
        en: { menu: "Requirements", title: "Requirement", space: "Entities" },
        ru: { menu: "Требования", title: "Требование", space: "Сущности" },
      },
    },
  },
  {
    name: "data-query.list",
    owner: "data-query",
    description: "Queries",
    entityType: "data-query",
    entityKind: "view.query",
    collection: {
      space: "Entities",
      label: "Queries",
      columns: ["title"],
      titleField: "title",
      detail: { operation: "data-query.get", inputField: "id", entityField: "entity", idField: "id" },
      locales: {
        en: { menu: "Queries", title: "Query", space: "Entities" },
        ru: { menu: "Запросы", title: "Запрос", space: "Сущности" },
      },
    },
  },
];

const noopInvoke: UiComponentContext["invoke"] = () => Promise.resolve({});

function makeContext(invoke: UiComponentContext["invoke"] = noopInvoke): UiComponentContext {
  const Disclosure = ({ label, children }: UiDisclosureProps) =>
    createElement("details", { open: true }, createElement("summary", null, label), children);
  const Button = ({ href, children }: { href?: string; children?: unknown }) =>
    createElement("a", { href }, children as never);
  return {
    instanceId: "test-instance",
    componentId: "test-component",
    renderBlock: () => {
      throw new Error("unused");
    },
    renderComponent: () => Promise.reject(new Error("unused")),
    operations: TEST_OPERATIONS,
    invoke,
    signal: new AbortController().signal,
    hasReactComponent: (id: string) => id === "ui.disclosure" || id === "ui.button",
    component: (id: string) => (id === "ui.disclosure" ? Disclosure : Button) as never,
  };
}

const QUOTE_TEXT = "ИИ не должен выдумывать, поэтому каждое предложение должно опираться на факт.";

const QUOTE_MODEL: UiObjectModel = {
  ref: { entityKind: "doc.requirement", id: "req-1" },
  owner: "requirement",
  revision: 1,
  schema: {
    entityType: "requirement",
    kind: "doc.requirement",
    titleField: "statement",
    fieldRules: {},
    bodyFields: [{ field: "statement", format: "markdown" }],
    acceptsBlocks: true,
  },
  title: "FR-001",
  properties: {},
  body: [],
  relations: [],
  fragmentStatements: [
    {
      blockId: "statement",
      statement: {
        id: "stmt-1",
        name: "fr-001-evidence",
        fragmentField: "statement",
        fragmentId: "statement",
        text: "Для любого фрагмента можно посмотреть его основания.",
      },
      grounds: [
        {
          toId: "quote-1",
          resolvedKind: "quote",
          resolvedEvidence: { text: QUOTE_TEXT, author: "Александр", reportedBy: "madarch-product-agent" },
        },
      ],
    },
  ],
};

test("CardEvidence renders quote text directly on card when bound to statement fragment (fr-001-evidence)", async () => {
  await withLocale("ru", () => {
    const html = renderToStaticMarkup(createElement(CardEvidence, { context: makeContext(), model: QUOTE_MODEL }));
    expect(html).toContain("Источники карточки");
    expect(html).toContain(`data-source-kind="quote"`);
    expect(html).toContain("Цитата · Дословно");
    expect(html).toContain(QUOTE_TEXT);
    expect(html).toContain("Александр");
    expect(html).toContain("Передал агент madarch-product-agent");
    expect(html).toContain("Открыть цитату");
    expect(html).toContain("#object/doc.quote/quote-1");
  });
});

const QUERY_SCHEMA = {
  prefix: "data-query",
  entityType: "data-query",
  kind: "view.query",
  titleField: "title",
  fields: ["slug", "title", "sourceOperation"],
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    selfEmbed: true,
    navigationSourceField: "sourceOperation",
    bodyFields: [],
  },
};

const queryInvoke: UiComponentContext["invoke"] = (op) => {
  if (op === "graph.types") return Promise.resolve({ schema: QUERY_SCHEMA });
  if (op === "graph.show") {
    return Promise.resolve({
      status: "found",
      id: "dq-req",
      fields: {
        id: "dq-req",
        entityType: "data-query",
        slug: "workspace:requirement",
        title: "Requirements",
        sourceOperation: "requirement.list",
        version: 1,
      },
    });
  }
  if (op === "graph.neighbors") return Promise.resolve({ status: "found", items: [] });
  return Promise.resolve({});
};

test("loadObjectModel localizes default data-query title via graph.show without titleSourceOperation", async () => {
  await withLocale("ru", async () => {
    const loaded = await loadObjectModel(
      makeContext(queryInvoke),
      { entityKind: "view.query", id: "dq-req" },
      new AbortController().signal,
    );
    expect(loaded.model.title).toBe("Требования");
  });
});

test("runI18n flags bare owner namespace passed to lookupLabel with collection locales", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alx-5812-i18n-"));
  try {
    const dir = path.join(tmp, "plugins/page/sample/src");
    const locales = path.join(tmp, "plugins/page/sample/locales");
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(locales, { recursive: true });
    fs.writeFileSync(path.join(locales, "en.json"), JSON.stringify({ title: "Sample" }));
    fs.writeFileSync(path.join(locales, "ru.json"), JSON.stringify({ title: "Пример" }));
    fs.writeFileSync(
      path.join(dir, "bad.ts"),
      `import { lookupLabel } from "@madarch/contract-i18n";
export const bad = (source: { owner: string; collection: { locales: Record<string, Record<string, string>> } }) =>
  lookupLabel(source.owner, source.collection.locales, "menu");
export const ok = (source: { owner: string; collection: { locales: Record<string, Record<string, string>> } }) =>
  lookupLabel(\`entity.\${source.owner}\`, source.collection.locales, "menu");
`,
    );
    const nsViolations = runI18n(tmp).filter((v) => v.rule === "i18n/entity-namespace");
    expect(nsViolations.length).toBe(1);
    expect(nsViolations[0]?.file).toContain("bad.ts");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
