import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization, localization } from "../packages/contracts/i18n/src/index.ts";
import { buildSchemaDiagramEngines } from "../plugins/page/catalog/src/schema-diagram.ts";
import { renderArchifyDocument } from "../plugins/renderer/archify/src/engine.ts";
import { DiagramRelationGroup } from "../plugins/ui/diagram-frame/src/relation-group.tsx";

const RU_LOC = {
  language: () => "ru",
  translate: (_ns: string, d: Record<string, Record<string, string>>, key: string) => d.ru?.[key] ?? d.en?.[key] ?? key,
  lookup: (_ns: string, d: Record<string, Record<string, string>>, key: string) => d.ru?.[key] ?? d.en?.[key],
  missing: (_ns: string, key: string) => `[missing:${key}]`,
};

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
  installLocalization(RU_LOC as never);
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
  installLocalization(RU_LOC as never);
  try {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      schema: { relations: { endpoints: { verifies: [["acceptance-criterion"], VERIFIABLE_TARGETS] } } },
      fields: [],
      relations: [{ id: "verifies", direction: "forward", label: "Проверяет", targetTypes: [] }],
    });

    expect(engines.map((e) => e.id)).toEqual(["likec4", "mermaid", "archify"]);
    for (const engine of engines) assertGroupedEngine(engine);

    const archify = engines.find((e) => e.id === "archify");
    expect(archify).toBeDefined();
    const rendered = await renderArchifyDocument(JSON.parse(archify?.source ?? "{}") as Record<string, unknown>);
    expect(rendered.html).toContain("<svg");
  } finally {
    installLocalization(prev);
  }
});

test("mixed schema excludes non-leaf targets from grouping", () => {
  withRuLocale(() => {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      schema: {
        relations: {
          endpoints: {
            verifies: [["acceptance-criterion"], ["requirement", "use-case", "rule", "statement"]],
            checks: [["test-case"], ["acceptance-criterion"]],
            touches: [["acceptance-criterion"], ["requirement"]],
          },
        },
      },
      fields: [],
      relations: [
        { id: "verifies", direction: "forward", label: "Проверяет", targetTypes: [] },
        { id: "checks", direction: "inverse", label: "Проверяется", targetTypes: [] },
        { id: "touches", direction: "forward", label: "Затрагивает", targetTypes: [] },
      ],
    });
    for (const engine of engines) {
      expect(engine.replaceViewport).toBeUndefined();
      expect(engine.relationGroups).toBeUndefined();
    }
  });
});

test("mixed schema with a 4+ group and an ungrouped edge keeps both and sets replaceViewport=false", () => {
  withRuLocale(() => {
    const engines = buildSchemaDiagramEngines({
      prefix: "acceptance-criterion",
      label: "Критерий приёмки",
      typeLabels: TARGET_LABELS,
      schema: {
        relations: {
          endpoints: {
            verifies: [["acceptance-criterion"], ["requirement", "use-case", "rule", "statement"]],
            checks: [["test-case"], ["acceptance-criterion"]],
          },
        },
      },
      fields: [],
      relations: [
        { id: "verifies", direction: "forward", label: "Проверяет", targetTypes: [] },
        { id: "checks", direction: "inverse", label: "Проверяется", targetTypes: [] },
      ],
    });
    for (const engine of engines) {
      expect(engine.replaceViewport).toBe(false);
      expect(engine.relationGroups?.length).toBe(1);
      expect(engine.relationGroups?.[0]?.targets.length).toBe(4);
      expect(engine.source).toContain("Связанные типы (4)");
      expect(engine.source).toContain("Тест-кейс");
    }
  });
});

test("Archify ERD handles 16+ distinct targets to a 0-field entity without marker-capacity errors", async () => {
  const prev = localization();
  installLocalization(RU_LOC as never);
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
      schema: { directedRelations: { outgoing, inverse: [], labels } },
      fields: [],
      relations: [],
    });
    const archify = engines.find((e) => e.id === "archify");
    const rendered = await renderArchifyDocument(JSON.parse(archify?.source ?? "{}") as Record<string, unknown>);
    expect(rendered.html).toContain("<svg");
  } finally {
    installLocalization(prev);
  }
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
