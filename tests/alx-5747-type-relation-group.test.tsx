import { z } from "zod";
import { catalogRelation as rel } from "../test-support/catalog-relation.ts";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization, localization, type Localization } from "../packages/contracts/i18n/src/index.ts";
import { compactRelatedFields } from "../plugins/page/catalog/src/model.ts";
import { buildSchemaDiagram, buildSchemaDiagramEngines } from "../plugins/page/catalog/src/schema-diagram.ts";
import { renderArchifyDocument } from "../plugins/renderer/archify/src/engine.ts";
import { DiagramRelationGroup } from "../plugins/ui/diagram-frame/src/relation-group.tsx";

const RU_LOC: Localization = {
  language: () => "ru",
  languages: () => ["ru", "en"],
  select: () => {},
  subscribe: () => () => {},
  translate: (_ns, d, key) => d.ru?.[key] ?? d.en?.[key] ?? key,
};

const archifyDocument = z.looseObject({ diagram_type: z.literal("erd") });

const TARGET_LABELS = new Map<string, string>([
  ["requirement", "Требование"],
  ["use-case", "Сценарии использования"],
  ["rule", "Архитектурное правило"],
  ["statement", "Утверждения"],
  ["adr", "Архитектурное решение"],
  ["task", "Задача"],
  ["milestone", "Веха"],
  ["component", "Компонент"],
  ["contract", "Контракт"],
  ["api-operation", "Операция API"],
  ["service", "Сервис"],
  ["module", "Модуль"],
  ["test-case", "Тест-кейс"],
]);

const VERIFIABLE_TARGETS = [
  "requirement",
  "use-case",
  "rule",
  "statement",
  "adr",
  "task",
  "milestone",
  "component",
  "contract",
  "api-operation",
  "service",
  "module",
];

function withRuLocale<T>(fn: () => T): T {
  const prev = localization();
  installLocalization(RU_LOC);
  try {
    return fn();
  } finally {
    installLocalization(prev);
  }
}

function assertGroupedEngine(engine: ReturnType<typeof buildSchemaDiagramEngines>[number]): void {
  expect(engine.replaceViewport).toBe(true);
  const group = engine.relationGroups?.[0];
  expect(group).toMatchObject({
    origin: "Критерий приёмки",
    relation: "Проверяет",
    heading: "Связанные типы",
    direction: "outgoing",
  });
  expect(group?.targets.map((t) => t.prefix)).toEqual(VERIFIABLE_TARGETS);
  expect(engine.source).toContain("Связанные типы (12)");
}

test("relationTarget collects all targets from schema.relations.endpoints and groups 4+ leaf targets across all 3 engines", async () => {
  const prev = localization();
  installLocalization(RU_LOC);
  try {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      fields: [],
      relations: VERIFIABLE_TARGETS.map((target) =>
        rel("acceptance-criterion", "verifies", "forward", target, "Проверяет"),
      ),
    });

    expect(engines.map((e) => e.id)).toEqual(["likec4", "mermaid", "archify"]);
    for (const engine of engines) assertGroupedEngine(engine);

    const archify = engines.find((e) => e.id === "archify");
    const rendered = await renderArchifyDocument(archifyDocument.parse(JSON.parse(archify?.source ?? "{}")));
    expect(rendered.html).toContain("<svg");
  } finally {
    installLocalization(prev);
  }
});

test("central entity with non-empty fields keeps viewport visible and avoids duplicate group nodes", () => {
  withRuLocale(() => {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      fields: [{ name: "statement", label: "Формулировка", kind: "Текст" }],
      relations: VERIFIABLE_TARGETS.map((target) =>
        rel("acceptance-criterion", "verifies", "forward", target, "Проверяет"),
      ),
    });
    for (const engine of engines) {
      expect(engine.replaceViewport).toBe(false);
      expect(engine.relationGroups?.length).toBe(1);
      expect(engine.viewportSource).toBeDefined();
      expect(engine.viewportSource).toContain("Формулировка");
      expect(engine.viewportSource).not.toContain("Связанные типы (12)");
      expect(engine.source).toContain("Связанные типы (12)");
    }
  });
});

const TEST_CASE_FIELDS = [
  { name: "id", label: "Код", kind: "Текст" },
  { name: "title", label: "Название", kind: "Текст" },
];

test("related entity fields are rendered in both Archify attributes and Mermaid entity blocks", async () => {
  const prev = localization();
  installLocalization(RU_LOC);
  try {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      typeFields: new Map([["test-case", TEST_CASE_FIELDS]]),
      fields: [{ name: "statement", label: "Формулировка", kind: "Текст" }],
      relations: [rel("acceptance-criterion", "checks", "inverse", "test-case", "Проверяется")],
    });
    const mermaid = engines.find((e) => e.id === "mermaid");
    expect(mermaid?.source).toContain("`Текст` `Код`");
    expect(mermaid?.source).toContain("`Текст` `Название`");

    const archify = engines.find((e) => e.id === "archify");
    const doc = archifyDocument
      .extend({
        entities: z.array(
          z.looseObject({
            id: z.string(),
            attributes: z.array(z.looseObject({ name: z.string(), type: z.string() })),
          }),
        ),
      })
      .parse(JSON.parse(archify?.source ?? "{}"));
    const related = doc.entities.find((item) => item.id === "test-case");
    expect(related?.attributes).toEqual([
      { name: "Код", type: "Текст" },
      { name: "Название", type: "Текст" },
    ]);
    const rendered = await renderArchifyDocument(doc);
    expect(rendered.html).toContain("<svg");
  } finally {
    installLocalization(prev);
  }
});

test("Archify preserves both directions when opposite edges connect the same target", async () => {
  const prev = localization();
  installLocalization(RU_LOC);
  try {
    const engines = buildSchemaDiagramEngines({
      prefix: "requirement",
      label: "Требование",
      typeLabels: TARGET_LABELS,
      fields: [{ name: "statement", label: "Формулировка", kind: "Текст" }],
      relations: [
        rel("requirement", "refines", "forward", "task", "Уточняет"),
        rel("requirement", "implements", "inverse", "task", "Реализует"),
      ],
    });
    const archify = engines.find((e) => e.id === "archify");
    const doc = archifyDocument
      .extend({
        relationships: z.array(
          z.looseObject({
            from: z.string(),
            to: z.string(),
            label: z.string(),
          }),
        ),
      })
      .parse(JSON.parse(archify?.source ?? "{}"));
    expect(doc.relationships).toHaveLength(2);
    expect(doc.relationships.some((r) => r.from === "requirement" && r.to === "task" && r.label === "Уточняет")).toBe(
      true,
    );
    expect(doc.relationships.some((r) => r.from === "task" && r.to === "requirement" && r.label === "Реализует")).toBe(
      true,
    );
    const rendered = await renderArchifyDocument(doc);
    expect(rendered.html).toContain("<svg");
  } finally {
    installLocalization(prev);
  }
});

test("Mermaid styles only the required triple and keeps other edges with the same predicate", () => {
  withRuLocale(() => {
    const source = buildSchemaDiagram({
      prefix: "service",
      label: "Сервис",
      typeLabels: TARGET_LABELS,
      fields: [],
      relations: [
        rel("service", "depends-on", "forward", "component", "Зависит от компонента", "Компонент", { required: true }),
        rel("service", "depends-on", "inverse", "component", "Нужен сервису"),
        rel("service", "depends-on", "inverse", "module", "Зависимость модуля"),
      ],
    });
    expect(source).toContain('service ||--o{ component : "Зависит от компонента"');
    expect(source).toContain('component o|..o{ service : "Нужен сервису"');
    expect(source).toContain('module o|..o{ service : "Зависимость модуля"');
  });
});

test("mixed schema excludes non-leaf targets from grouping", () => {
  withRuLocale(() => {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      fields: [],
      relations: [
        ...["requirement", "use-case", "rule", "statement"].map((target) =>
          rel("acceptance-criterion", "verifies", "forward", target, "Проверяет"),
        ),
        rel("acceptance-criterion", "checks", "inverse", "test-case", "Проверяется"),
        rel("acceptance-criterion", "touches", "forward", "requirement", "Затрагивает"),
      ],
    });
    for (const engine of engines) {
      expect(engine.replaceViewport).toBeUndefined();
      expect(engine.relationGroups).toBeUndefined();
    }
  });
});

test("mixed schema renders group only once by omitting it from viewportSource while keeping ungrouped edges", () => {
  withRuLocale(() => {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      fields: [],
      relations: [
        ...["requirement", "use-case", "rule", "statement"].map((target) =>
          rel("acceptance-criterion", "verifies", "forward", target, "Проверяет"),
        ),
        rel("acceptance-criterion", "checks", "inverse", "test-case", "Проверяется"),
      ],
    });
    for (const engine of engines) {
      expect(engine.replaceViewport).toBe(false);
      expect(engine.relationGroups?.length).toBe(1);
      expect(engine.relationGroups?.[0]?.targets.length).toBe(4);
      expect(engine.source).toContain("Связанные типы (4)");
      expect(engine.source).toContain("Тест-кейс");
      expect(engine.viewportSource).toContain("Тест-кейс");
      expect(engine.viewportSource).not.toContain("Связанные типы (4)");
    }
  });
});

test("Archify ERD handles 18 distinct targets to a 0-field hub across top and bottom sides without layout errors", async () => {
  const prev = localization();
  installLocalization(RU_LOC);
  try {
    const targets = Array.from({ length: 18 }, (_, i) => `target-${String(i + 1)}`);
    const typeLabels = new Map(targets.map((t, i) => [t, `Тип ${String(i + 1)}`]));
    const outgoing = targets.map((t, i) => ({ relation: `rel-${String(i + 1)}`, from: "hub", to: t }));
    const labels = Object.fromEntries(
      outgoing.map((edge, i) => [JSON.stringify(["forward", edge.relation, "hub", edge.to]), `Связь ${String(i + 1)}`]),
    );
    const engines = buildSchemaDiagramEngines({
      prefix: "hub",
      label: "Центр",
      typeLabels,
      fields: [],
      relations: outgoing.map(({ relation, from, to }) =>
        rel(from, relation, "forward", to, labels[JSON.stringify(["forward", relation, from, to])] ?? relation),
      ),
    });
    const archify = engines.find((e) => e.id === "archify");
    const rendered = await renderArchifyDocument(archifyDocument.parse(JSON.parse(archify?.source ?? "{}")));
    expect(rendered.html).toContain("<svg");
  } finally {
    installLocalization(prev);
  }
});

test("compactRelatedFields keeps all composite key fields and caps extra non-key fields", () => {
  withRuLocale(() => {
    const keyFields = Array.from({ length: 5 }, (_, i) => ({
      name: `k${String(i + 1)}`,
      label: `Ключ ${String(i + 1)}`,
      kind: "Текст",
      rules: ["Ключевое"],
    }));
    const extraFields = Array.from({ length: 6 }, (_, i) => ({
      name: `f${String(i + 1)}`,
      label: `Поле ${String(i + 1)}`,
      kind: "Текст",
      rules: [],
    }));
    const result = compactRelatedFields([...keyFields, ...extraFields]);
    expect(result.map((f) => f.name)).toEqual(["k1", "k2", "k3", "k4", "k5", "f1", "f2", "f3", "f4"]);
  });
});

test("DiagramRelationGroup renders Doop cw165gw23v structure with clickable links and direction", () => {
  const html = renderToStaticMarkup(
    <DiagramRelationGroup
      group={{
        id: "verifies_outgoing_group",
        origin: "Критерий приёмки",
        relation: "Проверяет",
        heading: "Связанные типы",
        direction: "outgoing",
        targets: [
          { id: "requirement", label: "Требование", href: "#catalog?type=requirement.list" },
          { id: "use-case", label: "Сценарии использования", href: "#catalog?type=use-case.list" },
          { id: "rule", label: "Архитектурное правило", href: "#catalog?type=rule.list" },
          { id: "statement", label: "Утверждения", href: "#catalog?type=statement.list" },
        ],
      }}
    />,
  );
  expect(html).toContain('data-testid="type-relation-group"');
  expect(html).toContain('data-direction="outgoing"');
  expect(html).toContain("<strong>Критерий приёмки</strong>");
  expect(html).toContain("<b>Связанные типы</b><span>4</span>");
  expect(html).toContain('href="#catalog?type=requirement.list"');
  expect(html).toContain("Проверяет");
});
