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

function withLocale<T = void>(lang: "ru" | "en", run: () => T | Promise<T>): Promise<T> {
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

const REQ_LOCALES = {
  en: { menu: "Requirements", title: "Requirement", space: "Entities" },
  ru: { menu: "Требования", title: "Требование", space: "Сущности" },
};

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
      detail: {
        operation: "requirement.get",
        inputField: "id",
        entityField: "entity",
        idField: "id",
        outgoingField: "outgoing",
      },
      locales: REQ_LOCALES,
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
    },
  },
  {
    name: "data-collection.list",
    owner: "data-collection",
    description: "Collections",
    entityType: "data-collection",
    entityKind: "view.collection",
    collection: {
      space: "Entities",
      label: "Collections",
      columns: ["name"],
      titleField: "name",
      detail: { operation: "data-collection.get", inputField: "id", entityField: "entity", idField: "id" },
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
    operations: [...TEST_OPERATIONS, { name: "graph.show", owner: "graph-operations", description: "show" }],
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
      statement: { id: "stmt-1", name: "fr-001-evidence", fragmentField: "statement", fragmentId: "statement" },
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

function makeQuerySchema(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    prefix: "data-query",
    entityType: "data-query",
    kind: "view.query",
    titleField: "title",
    systemConfig: true,
    fields: ["slug", "title", "sourceOperation"],
    presentation: {
      version: "1.0.0",
      acceptsBlocks: false,
      selfEmbed: true,
      navigationSourceField: "sourceOperation",
      bodyFields: [],
    },
    ...overrides,
  };
}

function makeShowInvoke(
  schema: Record<string, unknown>,
  fields: Record<string, unknown>,
): UiComponentContext["invoke"] {
  return (op) => {
    if (op === "graph.types") return Promise.resolve({ schema });
    if (op === "graph.show") return Promise.resolve({ status: "found", id: fields["id"], fields });
    if (op === "graph.neighbors") return Promise.resolve({ status: "found", items: [] });
    return Promise.resolve({});
  };
}

const queryFields = {
  id: "data-query-system",
  entityType: "data-query",
  slug: "workspace:requirement",
  title: "Requirements",
  sourceOperation: "requirement.list",
};

async function queryTitle(schema: Record<string, unknown>, fields: Record<string, unknown>, kind: string) {
  return withLocale("ru", async () => {
    const loaded = await loadObjectModel(
      makeContext(makeShowInvoke(schema, fields)),
      { entityKind: kind, id: String(fields["id"]) },
      new AbortController().signal,
    );
    return loaded.model.title;
  });
}

test("loadObjectModel localizes an isDefault data-query title in RU", async () => {
  const title = await withLocale("ru", async () => {
    const loaded = await loadObjectModel(
      makeContext(makeShowInvoke(makeQuerySchema(), { ...queryFields, isDefault: true })),
      { entityKind: "view.query", id: queryFields.id },
      new AbortController().signal,
    );
    return loaded.model.title;
  });
  expect(title).toBe("Требования");
});

test("loadObjectModel keeps the stored title of a user data-query even with a system-looking slug", async () => {
  const fields = { ...queryFields, id: "data-query-user", title: "Требования к релизу" };
  expect(await queryTitle(makeQuerySchema(), fields, "view.query")).toBe("Требования к релизу");
  expect(await queryTitle(makeQuerySchema(), { ...fields, isDefault: false }, "view.query")).toBe(
    "Требования к релизу",
  );
});

test("loadObjectModel preserves a user view.collection title with an <owner> slug suffix", async () => {
  const schema = makeQuerySchema({
    prefix: "data-collection",
    entityType: "data-collection",
    kind: "view.collection",
    titleField: "name",
    systemConfig: undefined,
    fields: ["slug", "name", "sourceOperation"],
  });
  const fields = {
    id: "data-collection-user",
    entityType: "data-collection",
    slug: "release:requirement",
    name: "Требования к релизу",
    sourceOperation: "requirement.list",
    isDefault: true,
  };
  expect(await queryTitle(schema, fields, "view.collection")).toBe("Требования к релизу");
});

const BLOCK_OPERATION: UiComponentContext["operations"][number] = {
  name: "block.list-by-owner",
  owner: "block",
  description: "blocks",
  objectRole: "blocks",
};

const REQUIREMENT_SCHEMA = {
  prefix: "requirement",
  entityType: "requirement",
  kind: "doc.requirement",
  titleField: "statement",
  fields: ["identifier", "statement"],
  presentation: { version: "1.0.0", acceptsBlocks: true, bodyFields: [{ field: "statement", format: "markdown" }] },
};

function requirementInvoke(seen: string[]): UiComponentContext["invoke"] {
  return (op) => {
    seen.push(op);
    if (op === "graph.types") return Promise.resolve({ schema: REQUIREMENT_SCHEMA });
    if (op === "graph.show") {
      const fields = { id: "req-1", entityType: "requirement", statement: "FR-001" };
      return Promise.resolve({ status: "found", id: "req-1", fields });
    }
    if (op === "block.list-by-owner") {
      return Promise.resolve({ items: [], blocks: [], statements: QUOTE_MODEL.fragmentStatements });
    }
    return Promise.resolve({ status: "found", items: [] });
  };
}

test("loadObjectModel reads card quote grounds from the block.list-by-owner operation", async () => {
  const seen: string[] = [];
  await withLocale("ru", async () => {
    const context = { ...makeContext(requirementInvoke(seen)), operations: [...TEST_OPERATIONS, BLOCK_OPERATION] };
    const ref = { entityKind: "doc.requirement", id: "req-1" };
    const loaded = await loadObjectModel(context, ref, new AbortController().signal);
    expect(seen).toContain("block.list-by-owner");
    const html = renderToStaticMarkup(createElement(CardEvidence, { context: makeContext(), model: loaded.model }));
    expect(html).toContain(QUOTE_TEXT);
  });
});

function withGateFixture(files: Readonly<Record<string, string>>, run: (root: string) => void): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alx-5812-i18n-"));
  try {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
      fs.writeFileSync(path.join(tmp, file), text);
    }
    run(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const SAMPLE_LOCALES = {
  "plugins/page/sample/locales/en.json": JSON.stringify({ title: "Sample" }),
  "plugins/page/sample/locales/ru.json": JSON.stringify({ title: "Пример" }),
};

test("runI18n flags bare owner namespace passed to lookupLabel with collection locales", () => {
  withGateFixture(
    {
      ...SAMPLE_LOCALES,
      "plugins/page/sample/src/bad.ts": `import { lookupLabel } from "@madarch/contract-i18n";
export const bad = (source: { owner: string; collection: { locales: Record<string, Record<string, string>> } }) =>
  lookupLabel(source.owner, source.collection.locales, "menu");
export const ok = (source: { owner: string; collection: { locales: Record<string, Record<string, string>> } }) =>
  lookupLabel(\`entity.\${source.owner}\`, source.collection.locales, "menu");
`,
    },
    (root) => {
      const violations = runI18n(root).filter((v) => v.rule === "i18n/entity-namespace");
      expect(violations.length).toBe(1);
      expect(violations[0]?.file).toContain("bad.ts");
    },
  );
});

const MODEL_OK = `function defaultQuerySourceOperation(entity: Record<string, unknown>) {
  return entity["isDefault"] === true ? "x" : undefined;
}
`;
const SCHEMA_OK = `export const schema = { fields: { isDefault: { type: "boolean" } } };\n`;
const DEFAULTS_OK = `function buildDefaultQueryNode() { return { isDefault: true }; }\n`;
const QUERY_FILES = {
  "plugins/entity/data-query/src/schema.ts": SCHEMA_OK,
  "plugins/entity/data-query/src/defaults.ts": DEFAULTS_OK,
  "plugins/page/object/src/model.ts": MODEL_OK,
};

function contractViolations(files: Readonly<Record<string, string>>): string[] {
  const found: string[] = [];
  withGateFixture({ ...SAMPLE_LOCALES, ...files }, (root) => {
    for (const v of runI18n(root)) if (v.rule === "i18n/default-query-title") found.push(path.basename(v.file));
  });
  return found;
}

test("runI18n accepts the explicit isDefault system-query contract", () => {
  expect(contractViolations(QUERY_FILES)).toEqual([]);
});

test("runI18n flags a lost isDefault marker in schema, defaults or object model", () => {
  const lost = "export const x = 1;\n";
  expect(contractViolations({ ...QUERY_FILES, "plugins/entity/data-query/src/schema.ts": lost })).toEqual([
    "schema.ts",
  ]);
  expect(contractViolations({ ...QUERY_FILES, "plugins/entity/data-query/src/defaults.ts": lost })).toEqual([
    "defaults.ts",
  ]);
  expect(contractViolations({ ...QUERY_FILES, "plugins/page/object/src/model.ts": lost })).toEqual(["model.ts"]);
});

test("runI18n flags crypto.subtle in browser page code", () => {
  withGateFixture(
    {
      ...SAMPLE_LOCALES,
      "plugins/page/sample/src/hash.ts": "export const h = (d: BufferSource) => crypto.subtle.digest('SHA-256', d);\n",
    },
    (root) => {
      const violations = runI18n(root).filter((v) => v.rule === "i18n/browser-subtle-crypto");
      expect(violations.length).toBe(1);
    },
  );
});
