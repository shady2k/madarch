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

async function sha256EntityId(prefix: string, slug: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([slug, null])));
  const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${hex}`;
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

test("loadObjectModel localizes system default data-query title in RU without titleSourceOperation", async () => {
  const slug = "workspace:requirement";
  const id = await sha256EntityId("data-query", slug);
  const fields = { id, entityType: "data-query", slug, title: "Requirements", sourceOperation: "requirement.list" };
  await withLocale("ru", async () => {
    const loaded = await loadObjectModel(
      makeContext(makeShowInvoke(makeQuerySchema(), fields)),
      { entityKind: "view.query", id },
      new AbortController().signal,
    );
    expect(loaded.model.title).toBe("Требования");
  });
});

test("loadObjectModel preserves user view.collection title even with :<owner> slug suffix", async () => {
  const schema = makeQuerySchema({
    prefix: "data-collection",
    entityType: "data-collection",
    kind: "view.collection",
    titleField: "name",
    systemConfig: undefined,
    fields: ["slug", "name", "sourceOperation"],
  });
  const slug = "release:requirement";
  const id = await sha256EntityId("data-collection", slug);
  const fields = {
    id,
    entityType: "data-collection",
    slug,
    name: "Требования к релизу",
    sourceOperation: "requirement.list",
  };
  await withLocale("ru", async () => {
    const loaded = await loadObjectModel(
      makeContext(makeShowInvoke(schema, fields)),
      { entityKind: "view.collection", id },
      new AbortController().signal,
    );
    expect(loaded.model.title).toBe("Требования к релизу");
  });
});

test("loadObjectModel preserves non-default data-query title when id does not match default hash", async () => {
  const fields = {
    id: "data-query-custom-user",
    entityType: "data-query",
    slug: "release:requirement",
    title: "Требования к релизу",
    sourceOperation: "requirement.list",
  };
  await withLocale("ru", async () => {
    const loaded = await loadObjectModel(
      makeContext(makeShowInvoke(makeQuerySchema(), fields)),
      { entityKind: "view.query", id: "data-query-custom-user" },
      new AbortController().signal,
    );
    expect(loaded.model.title).toBe("Требования к релизу");
  });
});

const GRAPH_SHOW_MAP: Readonly<Record<string, Record<string, unknown>>> = {
  "req-1": { id: "req-1", entityType: "requirement", statement: "FR-001" },
  "stmt-1": { id: "stmt-1", name: "fr-001-evidence", fragmentField: "statement" },
  "quote-1": { id: "quote-1", text: QUOTE_TEXT, author: "Александр" },
};

const GRAPH_NEIGHBORS_MAP: Readonly<Record<string, readonly Record<string, unknown>[]>> = {
  "req-1": [
    {
      id: "rel-1",
      fromId: "req-1",
      toId: "stmt-1",
      relationType: "has-statement",
      neighbor: { id: "stmt-1", type: "statement", title: "fr-001-evidence" },
    },
  ],
  "stmt-1": [
    {
      id: "rel-2",
      fromId: "stmt-1",
      toId: "quote-1",
      relationType: "grounded-in",
      neighbor: { id: "quote-1", type: "quote", title: "Александр" },
    },
  ],
};

const reqGraphInvoke: UiComponentContext["invoke"] = (op, raw) => {
  const id = (raw as { id?: string }).id ?? "";
  if (op === "graph.types") {
    return Promise.resolve({
      schema: {
        prefix: "requirement",
        entityType: "requirement",
        kind: "doc.requirement",
        titleField: "statement",
        fields: ["identifier", "statement"],
        presentation: {
          version: "1.0.0",
          acceptsBlocks: true,
          bodyFields: [{ field: "statement", format: "markdown" }],
        },
      },
    });
  }
  if (op === "graph.show" && GRAPH_SHOW_MAP[id])
    return Promise.resolve({ status: "found", id, fields: GRAPH_SHOW_MAP[id] });
  if (op === "graph.neighbors") return Promise.resolve({ status: "found", items: GRAPH_NEIGHBORS_MAP[id] ?? [] });
  return Promise.resolve({ status: "found", items: [] });
};

test("loadObjectModel loads quote grounds via graph fallback when block plugin is absent", async () => {
  await withLocale("ru", async () => {
    const loaded = await loadObjectModel(
      makeContext(reqGraphInvoke),
      { entityKind: "doc.requirement", id: "req-1" },
      new AbortController().signal,
    );
    const html = renderToStaticMarkup(createElement(CardEvidence, { context: makeContext(), model: loaded.model }));
    expect(html).toContain("Цитата · Дословно");
    expect(html).toContain(QUOTE_TEXT);
    expect(html).toContain("Александр");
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
