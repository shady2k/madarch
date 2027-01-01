import { catalogRelation as rel } from "../test-support/catalog-relation.ts";
import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { graphRow, graphValue } from "../packages/contracts/graph/src/index.ts";
import { graphOperation } from "../packages/contracts/graph/src/operations.ts";
import { fixtureComponent, fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import type {
  UiComponentContext,
  UiCollectionViewProps,
  UiFieldHeadingProps,
  UiIconProps,
  UiDefinitionListProps,
  UiPageHeaderProps,
} from "../packages/contracts/ui/src/index.ts";
import {
  loadCatalogEntries,
  matchesQuery,
  queryMatchRank,
  rankCatalogEntries,
  type CatalogEntry,
} from "../plugins/page/catalog/src/model.ts";
import { catalogFieldLabel } from "../plugins/page/catalog/src/field-labels.ts";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import ReadingLayoutPlugin from "../plugins/ui/reading-layout/src/browser.tsx";
import RelationRailPlugin from "../plugins/ui/relation-rail/src/browser.tsx";
import TypeAuthoringGuidePlugin from "../plugins/ui/type-authoring-guide/src/browser.tsx";
import { FieldsView } from "../plugins/ui/collection-view/src/fields.tsx";
import { schemaView } from "../packages/entity-runtime/src/schema.ts";
import { buildSchemaDiagramEngines } from "../plugins/page/catalog/src/schema-diagram.ts";
import { renderArchifyDocument } from "../plugins/renderer/archify/src/engine.ts";

function entry(
  overrides: Partial<CatalogEntry> & Pick<CatalogEntry, "prefix" | "label" | "areaId" | "areaLabel">,
): CatalogEntry {
  return {
    pluginId: `entity.${overrides.prefix}`,
    enabled: true,
    listOp: `${overrides.prefix}.list`,
    areaOrder: 0,
    openLabel: overrides.label,
    section: overrides.areaLabel,
    about: "",
    fields: [],
    relations: [],
    schemaDiagram: "",
    ...overrides,
  };
}

test("rankCatalogEntries puts exact and prefix label matches strictly above area and description matches", () => {
  const area = "Требования";
  const items: CatalogEntry[] = [
    entry({ prefix: "acceptance-criterion", label: "Критерии приёмки", areaId: "req", areaLabel: area }),
    entry({ prefix: "glossary-term", label: "Глоссарий", areaId: "req", areaLabel: area }),
    entry({ prefix: "defect", label: "Дефекты", areaId: "req", areaLabel: area }),
    entry({ prefix: "rule", label: "Правила", areaId: "req", areaLabel: area, about: "Ограничения и требования" }),
    entry({ prefix: "test-case", label: "Тесты", areaId: "req", areaLabel: area }),
    entry({ prefix: "requirement", label: "Требования", areaId: "req", areaLabel: area }),
    entry({ prefix: "requirement-note", label: "Требования к релизам", areaId: "other", areaLabel: "Прочее" }),
  ];

  const ranked = rankCatalogEntries(items, "требования");
  expect(ranked[0]?.prefix).toBe("requirement");
  expect(ranked[1]?.prefix).toBe("requirement-note");
  expect(ranked[2]?.prefix).toBe("rule");
  expect(ranked.length).toBe(items.length);

  // Prefix match beats description/area match
  expect(queryMatchRank(items[5]!, "требов")).toBeLessThan(queryMatchRank(items[3]!, "требов")!);
  expect(queryMatchRank(items[3]!, "требов")).toBeLessThan(queryMatchRank(items[0]!, "требов")!);

  // Empty query preserves original order
  expect(rankCatalogEntries(items, "   ").map((x) => x.prefix)).toEqual(items.map((x) => x.prefix));

  // matchesQuery matches queryMatchRank definition
  expect(matchesQuery(items[5]!, "требования")).toBe(true);
  expect(matchesQuery(items[5]!, "несуществующийзапрос")).toBe(false);
});

const Header = ({ title }: UiPageHeaderProps) => <h2>{title}</h2>;
const DefinitionList = ({ items }: UiDefinitionListProps) => (
  <dl>
    {items.map((item) => (
      <div key={item.id}>
        <dt>{String(item.label)}</dt>
        <dd>{String(item.value)}</dd>
      </div>
    ))}
  </dl>
);

function catalogContext(
  options: Pick<UiComponentContext, "operations" | "invoke"> = {
    operations: [],
    invoke: () => Promise.resolve({}),
  },
): UiComponentContext {
  const stub = () => null;
  const InlineContent = ({ source }: { readonly source?: string }) => <span>{source ?? ""}</span>;
  const FieldHeading = ({ label }: { readonly label: string }) => <strong>{label}</strong>;
  const Icon = ({ name }: { readonly name: string }) => <span data-icon={name} />;
  return fixtureUiContext(
    {
      "ui.icon": fixtureProps<UiIconProps>(Icon),
      "ui.page-header": fixtureProps(Header),
      "ui.definition-list": fixtureProps(DefinitionList),
      "ui.record-header": stub,
      "ui.tabs": stub,
      "ui.button": stub,
      "ui.badge": stub,
      "ui.collection-message": stub,
      "ui.inline-content": fixtureProps(InlineContent),
      "ui.field-heading": fixtureProps<UiFieldHeadingProps>(FieldHeading),
      "ui.typography": stub,
      "ui.schema-view": stub,
      "ui.reading-layout": fixtureComponent(ReadingLayoutPlugin),
      "ui.relation-rail": fixtureComponent(RelationRailPlugin),
      "ui.type-authoring-guide": fixtureComponent(TypeAuthoringGuidePlugin),
      "ui.collection-view": fixtureComponent<UiCollectionViewProps>(({ context, props }) => {
        if (!props) throw new Error("Missing catalog field view props");
        return <FieldsView context={context} raw={props} />;
      }),
    },
    { ...options, pages: [] },
    stub,
  );
}

function makeLocalization(lang: string): Localization {
  return {
    language: () => lang,
    languages: () => ["en", "ru"],
    select: () => {},
    subscribe: () => () => {},
    translate: (_ns, d, key) => d[lang]?.[key] ?? d.en?.[key] ?? key,
  };
}

const localeDictionary = z.record(z.string(), z.string());
const schemaModule = z.object({
  schema: z.object({
    fields: graphRow,
    relations: z
      .object({ endpoints: z.record(z.string(), z.tuple([z.string().array(), z.string().array()])).optional() })
      .optional(),
  }),
});
const archifyRelationships = graphRow.and(z.object({ relationships: graphValue.array() }));

test("CatalogTypePage localizes authoringGuide field labels instead of rendering raw English keys", () => {
  const context = catalogContext();
  const req = entry({
    prefix: "requirement",
    label: "Требования",
    areaId: "req",
    areaLabel: "Требования",
    fields: [
      { name: "statement", label: "Формулировка", kind: "Текст" },
      { name: "type", label: "Тип", kind: "Выбор" },
    ],
    authoringGuide: {
      hints: { statement: "Проверяемое требование", type: "Функциональное или нефункциональное" },
      avoid: ["Избегайте расплывчатых формулировок"],
      example: "Система отвечает быстрее 200 мс",
    },
    authoringGuideLabels: {
      statement: "Формулировка",
      type: "Тип",
    },
  });

  const html = renderToStaticMarkup(<CatalogTypePage context={context} entry={req} />);
  expect(html).toContain('data-testid="catalog-authoring-guide"');
  expect(html).toContain("Формулировка");
  expect(html).toContain("Проверяемое требование");
  expect(html).toContain("Тип");
  expect(html).toContain("Функциональное или нефункциональное");
  expect(html).not.toContain('data-testid="type-authoring-fill"');
  expect(html).not.toContain("<dt>statement</dt>");
  expect(html).not.toContain("<dt>type</dt>");
});

test("gate: every entity authoringGuide hint key has localized en and ru labels", async () => {
  const entityDir = join(process.cwd(), "plugins/entity");
  const prev = localization();
  try {
    for (const lang of ["en", "ru"] as const) {
      installLocalization(makeLocalization(lang));
      const missing: string[] = [];
      for (const name of readdirSync(entityDir)) {
        const schemaFile = join(entityDir, name, "src/schema.ts");
        if (!existsSync(schemaFile)) continue;
        const mod = (await import(schemaFile)) as {
          schema?: { authoringGuide?: { locales?: Record<string, { hints?: Record<string, string> }> } };
        };
        const hints = mod.schema?.authoringGuide?.locales?.[lang]?.hints;
        if (!hints) continue;
        const enFile = join(entityDir, name, "locales/en.json");
        const ruFile = join(entityDir, name, "locales/ru.json");
        const locales = {
          en: existsSync(enFile) ? (JSON.parse(readFileSync(enFile, "utf8")) as Record<string, string>) : {},
          ru: existsSync(ruFile) ? (JSON.parse(readFileSync(ruFile, "utf8")) as Record<string, string>) : {},
        };
        for (const path of Object.keys(hints)) {
          const label = catalogFieldLabel(name, locales, path);
          if (label.startsWith("[") || label === path) {
            missing.push(`${lang}:${name}.${path} -> ${label}`);
          }
        }
      }
      expect(missing).toEqual([]);
    }
  } finally {
    installLocalization(prev);
  }
});

type CatalogEntitySchema = z.infer<typeof schemaModule>["schema"];

type CatalogSchemaEdge = { relation: string; from: string; to: string };

function appendSchemaEdge(index: Map<string, CatalogSchemaEdge[]>, kind: string, edge: CatalogSchemaEdge): void {
  const list = index.get(kind);
  if (list) list.push(edge);
  else index.set(kind, [edge]);
}

function schemaRelations(schemas: readonly CatalogEntitySchema[]) {
  const outgoing = new Map<string, CatalogSchemaEdge[]>();
  const inverse = new Map<string, CatalogSchemaEdge[]>();
  for (const schema of schemas) {
    const endpoints = schema.relations?.endpoints ?? {};
    for (const [relation, [sources, targets]] of Object.entries(endpoints)) {
      for (const from of sources) {
        for (const to of targets) {
          const edge = { relation, from, to };
          appendSchemaEdge(outgoing, from, edge);
          appendSchemaEdge(inverse, to, edge);
        }
      }
    }
  }
  return { outgoing, inverse };
}

test("Archify ERD renders high-fan-in entity schemas without marker-capacity errors", async () => {
  const entityDir = join(process.cwd(), "plugins/entity");
  const typeLabels = new Map<string, string>();
  const schemas = new Map<string, { schema: CatalogEntitySchema; ru: Record<string, string>; label: string }>();
  for (const name of readdirSync(entityDir)) {
    const schemaFile = join(entityDir, name, "src/schema.ts");
    const ruFile = join(entityDir, name, "locales/ru.json");
    if (!existsSync(schemaFile)) continue;
    const mod = schemaModule.parse(await import(schemaFile));
    const ru = existsSync(ruFile) ? (JSON.parse(readFileSync(ruFile, "utf8")) as Record<string, string>) : {};
    const label = ru.menu ?? ru.title ?? name;
    typeLabels.set(name, label);
    schemas.set(name, { schema: mod.schema, ru, label });
  }
  const { outgoing, inverse } = schemaRelations([...schemas.values()].map(({ schema }) => schema));
  for (const name of ["requirement", "acceptance-criterion", "software-system"]) {
    const entryData = schemas.get(name)!;
    const fields = Object.keys(entryData.schema.fields).map((k) => ({
      name: k,
      label: entryData.ru[`field-${k}`] ?? k,
      kind: "text",
    }));
    const engines = buildSchemaDiagramEngines({
      prefix: name,
      label: entryData.label,
      typeLabels,
      fields,
      relations: [
        ...(outgoing.get(name) ?? []).map(({ relation, to }) => rel(name, relation, "forward", to, relation)),
        ...(inverse.get(name) ?? []).map(({ relation, from }) => rel(name, relation, "inverse", from, relation)),
      ],
    });
    const archify = engines.find((e) => e.id === "archify")!;
    const hasSelf =
      (outgoing.get(name) ?? []).some((edge) => edge.to === name) ||
      (inverse.get(name) ?? []).some((edge) => edge.from === name);
    if (hasSelf) expect(archify.notice).toBeTruthy();
    const rendered = await renderArchifyDocument(graphRow.parse(JSON.parse(archify.source)));
    expect(rendered.html).toContain("<svg");
  }
});

test("loadCatalogEntries populates authoringGuideLabels and CatalogTypePage renders them without raw keys", async () => {
  const prev = localization();
  installLocalization(makeLocalization("ru"));
  try {
    const { schema } = await import("../plugins/entity/requirement/src/schema.ts");
    const reqEn = localeDictionary.parse(
      JSON.parse(readFileSync("plugins/entity/requirement/locales/en.json", "utf8")),
    );
    const reqRu = localeDictionary.parse(
      JSON.parse(readFileSync("plugins/entity/requirement/locales/ru.json", "utf8")),
    );
    const replies = new Map([[graphOperation.types.name, { schema: schemaView(schema) }]]);
    const context = catalogContext({
      operations: [
        {
          name: "requirement.list",
          owner: "requirement",
          description: "List requirements",
          collection: {
            ...{ menu: "Требования", description: "Что должна обеспечивать система" },
            space: "entities",
            label: "Требования",
            columns: [],
            schemaOperation: "requirement.schema",
            locales: { en: reqEn, ru: reqRu },
          },
        },
        { name: graphOperation.types.name, owner: "graph", description: "Graph types" },
      ],
      invoke: (op) => Promise.resolve(replies.get(op) ?? { items: [], total: 0 }),
    });

    const loaded = await loadCatalogEntries(context);
    const req = loaded.find((item) => item.prefix === "requirement");
    expect(req).toBeDefined();
    expect(req!.authoringGuideLabels?.statement).toBe("Формулировка");
    expect(req!.authoringGuideLabels?.type).toBe("Тип");

    const html = renderToStaticMarkup(<CatalogTypePage context={context} entry={req!} />);
    expect(html).toContain("Формулировка");
    expect(html).toContain("Тип");
    expect(html).not.toContain('data-testid="type-authoring-fill"');
    expect(html).not.toContain("<dt>statement</dt>");
    expect(html).not.toContain("<dt>type</dt>");
    expect(html).not.toContain("[missing:");
  } finally {
    installLocalization(prev);
  }
});

test("Archify ERD handles 3+ parallel relationships to a 0-field target without marker-capacity error", async () => {
  const engines = buildSchemaDiagramEngines({
    prefix: "requirement",
    label: "Требования",
    typeLabels: new Map([["task", "Задачи"]]),
    fields: ["f1", "f2", "f3", "f4", "f5"].map((k) => ({ name: k, label: k, kind: "Текст" })),
    relations: [
      rel("requirement", "verifies", "forward", "task", "verifies"),
      rel("requirement", "affects", "forward", "task", "affects"),
      rel("requirement", "implements", "inverse", "task", "implements"),
    ],
  });
  const archify = engines.find((e) => e.id === "archify")!;
  const rendered = await renderArchifyDocument(graphRow.parse(JSON.parse(archify.source)));
  expect(rendered.html).toContain("<svg");
});

test("Archify ERD bundles 16 parallel relationships to a 0-field target without marker-capacity error", async () => {
  const outgoing = Array.from({ length: 16 }, (_, i) => ({
    relation: `rel-${String(i + 1)}`,
    from: "requirement",
    to: "task",
  }));
  const engines = buildSchemaDiagramEngines({
    prefix: "requirement",
    label: "Требования",
    typeLabels: new Map([["task", "Задачи"]]),
    fields: ["f1", "f2", "f3", "f4", "f5"].map((k) => ({ name: k, label: k, kind: "Текст" })),
    relations: outgoing.map(({ relation, from, to }) => rel(from, relation, "forward", to, `Связь ${relation}`)),
  });
  const archify = engines.find((e) => e.id === "archify")!;
  const doc = archifyRelationships.parse(JSON.parse(archify.source));
  expect(doc.relationships.length).toBe(1);
  const rendered = await renderArchifyDocument(doc);
  expect(rendered.html).toContain("<svg");
});
