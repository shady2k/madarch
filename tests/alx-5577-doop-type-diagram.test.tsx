import { z } from "zod";
import { fixtureComponent, fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import { catalogRelation as rel } from "../test-support/catalog-relation.ts";
import pullRequestPackage from "../plugins/entity/pull-request/package.json";
import repositoryRu from "../plugins/entity/repository/locales/ru.json";
import presetRu from "../plugins/preset/product-management/locales/ru.json";
import pullRequestRu from "../plugins/entity/pull-request/locales/ru.json";
import { expect, test } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { UiCollectionViewProps, UiDiagramFrameProps } from "../packages/contracts/ui/src/index.ts";
import { CatalogTypePage } from "../plugins/page/catalog/src/type-page.tsx";
import type { CatalogEntry } from "../plugins/page/catalog/src/model.ts";
import { groupRelations } from "../plugins/page/catalog/src/presentation.ts";
import { buildSchemaDiagramEngines } from "../plugins/page/catalog/src/schema-diagram.ts";
import { FieldsView } from "../plugins/ui/collection-view/src/fields.tsx";
import DiagramFrame from "../plugins/ui/diagram-frame/src/browser.tsx";
import SchemaViewPlugin from "../plugins/ui/schema-view/src/browser.tsx";
import ReadingLayoutPlugin from "../plugins/ui/reading-layout/src/browser.tsx";
import RelationRailPlugin from "../plugins/ui/relation-rail/src/browser.tsx";
import TypeAuthoringGuidePlugin from "../plugins/ui/type-authoring-guide/src/browser.tsx";

interface StubProps {
  readonly "data-testid"?: string;
  readonly "aria-label"?: string;
  readonly "aria-pressed"?: boolean;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly content?: ReactNode;
  readonly trigger?: ReactNode;
  readonly variant?: string;
  readonly title?: string;
  readonly titleStyle?: string;
  readonly source?: string;
  readonly label?: string;
  readonly name?: string;
  readonly testId?: string;
  readonly activeId?: string;
  readonly format?: string;
  readonly value?: string;
  readonly language?: string;
  readonly size?: string;
  readonly options?: readonly { value: string; label: string }[];
  readonly items?: readonly { id: string; label: string; value?: string }[];
  readonly fields?: readonly { key: string }[];
  readonly data?: { rows?: readonly { label?: string; hint?: string }[] };
}
type StubComponent = (props: StubProps) => ReactElement | null;
type FixtureRegistry = Readonly<Record<string, ReturnType<typeof fixtureComponent>>>;

const asStr = (value: string | undefined): string => (typeof value === "string" ? value : "");

function makeContext(registry: Readonly<Record<string, StubComponent>>, plugins: FixtureRegistry = {}) {
  return fixtureUiContext(
    {
      ...Object.fromEntries(Object.entries(registry).map(([id, render]) => [id, fixtureProps(render)])),
      ...plugins,
    },
    { pages: [] },
    () => null,
  );
}

const ButtonStub: StubComponent = (props) =>
  createElement(
    "button",
    {
      type: "button",
      "data-testid": props["data-testid"],
      "aria-label": props["aria-label"],
      "aria-pressed": props["aria-pressed"],
    },
    props.children,
  );

const BadgeStub: StubComponent = (props) =>
  createElement("span", { "data-badge": asStr(props.variant) }, props.children);

const sampleEntry: CatalogEntry = {
  pluginId: "system.entity.state",
  enabled: true,
  listOp: "state.list",
  prefix: "state",
  label: "State",
  areaId: "architecture",
  areaLabel: "Architecture",
  areaOrder: 1,
  pageId: "states",
  openLabel: "Open records",
  section: "Architecture",
  about: "State machine node",
  count: 12,
  keyFields: ["name"],
  idPrefix: "st",
  fields: [
    { name: "name", label: "Name", kind: "Text", rules: ["Key", "Required"] },
    { name: "note", label: "Note", kind: "Text", rules: ["Optional"] },
  ],
  relations: [
    rel("state", "constrains", "forward", "rule", "Constrains", "Rule", { required: true }),
    rel("state", "hasPart", "inverse", "feature", "Part of", "Feature"),
    rel("state", "transition-from", "inverse", "transition", "Transition source", "Transition", { managed: true }),
  ],
  schemaDiagram: "erDiagram\n  state { text name }",
};

function catalogRegistry(): Record<string, StubComponent> {
  const reg: Record<string, StubComponent> = {
    "ui.inline-content": (p) => createElement("span", null, asStr(p.source)),
    "ui.field-heading": (p) => createElement("strong", null, asStr(p.label)),
    "ui.record-header": (p) =>
      createElement(
        "header",
        { "data-record-header": asStr(p.title), "data-title-style": asStr(p.titleStyle) },
        p.actions,
      ),
    "ui.page-header": (p) =>
      createElement("h2", { "data-section": asStr(p.title), "data-title-style": asStr(p.titleStyle) }),
    "ui.definition-list": (p) => {
      const items = p.items ?? [];
      return createElement(
        "dl",
        { "data-definition-list": asStr(p.variant) },
        items.map((item) => createElement("div", { key: item.id }, `${item.label}:${item.value ?? ""}`)),
      );
    },
    "ui.card": (p) => createElement("div", null, p.content),
    "ui.badge": BadgeStub,
    "ui.button": ButtonStub,
    "ui.tabs": (p) => {
      const items = p.items ?? [];
      return createElement(
        "nav",
        { "data-testid": asStr(p.testId), "data-active-tab": asStr(p.activeId) },
        items.map((item) => createElement("span", { key: item.id }, item.label)),
      );
    },
    "ui.collection-view": (p) => {
      const fields = p.fields ?? [];
      const rows = p.data?.rows ?? [];
      return createElement(
        "div",
        {
          "data-collection": "catalog-fields",
          "data-cols": fields.map((f) => f.key).join(","),
        },
        rows.map((r, i) => createElement("span", { key: String(i) }, `${r.label ?? ""}:${r.hint ?? ""}`)),
      );
    },
  };
  return reg;
}

function catalogContext(plugins: FixtureRegistry = {}) {
  return makeContext(catalogRegistry(), {
    "ui.reading-layout": fixtureComponent(ReadingLayoutPlugin),
    "ui.relation-rail": fixtureComponent(RelationRailPlugin),
    "ui.type-authoring-guide": fixtureComponent(TypeAuthoringGuidePlugin),
    ...plugins,
  });
}

function diagramRegistry(): Record<string, StubComponent> {
  return {
    "ui.button": ButtonStub,
    "ui.reading-content": (p) => createElement("div", { "data-reading": asStr(p.format) }, asStr(p.source)),
    "ui.dialog": (p) => createElement("div", { "data-dialog": "1" }, p.trigger),
    "ui.segmented-choice": (p) => {
      const options = p.options ?? [];
      return createElement(
        "div",
        { "data-testid": asStr(p.testId), "data-value": asStr(p.value) },
        options.map((o) => createElement("span", { key: o.value }, o.label)),
      );
    },
    "ui.code-frame": (p) => createElement("pre", { "data-code-frame": asStr(p.language) }, asStr(p.source)),
    "ui.alert": (p) => createElement("div", { "data-alert": asStr(p.variant) }, p.children),
  };
}

const engines = [
  { id: "likec4", label: "LikeC4", format: "likec4", source: "model { a = component }" },
  { id: "mermaid", label: "Mermaid", format: "mermaid", source: "flowchart LR\nA-->B" },
  { id: "archify", label: "Archify", format: "archify", source: "graph { a -> b }" },
];

test("groupRelations splits required owner, outgoing references, and incoming references", () => {
  const groups = groupRelations([
    rel("state", "blocks", "forward", "other", "Blocks"),
    rel("state", "owner", "forward", "other", "Owner", "Other", { required: true }),
    rel("state", "depends", "inverse", "other", "Depends on"),
    rel("state", "transition-from", "inverse", "other", "From state", "Other", { managed: true }),
    rel("state", "parent-key", "inverse", "other", "Parent", "Other", { keyOnly: true }),
  ]);
  expect(groups.map((g) => g.id)).toEqual(["required", "outgoing", "incoming"]);
  expect(groups[0]?.items.map((r) => r.label)).toEqual(["Owner"]);
  expect(groups[1]?.items.map((r) => r.label)).toEqual(["Blocks"]);
  expect(groups[2]?.items.map((r) => r.label)).toEqual(["Depends on", "From state", "Parent"]);
});

test("CatalogTypePage renders type passport, 3 relation groups, and rules column", () => {
  const context = catalogContext();
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry: sampleEntry }));
  expect(html).toContain('data-testid="type-passport"');
  expect(html).toContain('data-testid="type-page-tabs"');
  expect(html).toContain("About type");
  expect(html).toContain("st");
  expect(html).toContain('data-testid="type-relations-required"');
  expect(html).toContain('data-testid="type-relations-outgoing"');
  expect(html).toContain('data-testid="type-relations-incoming"');
  expect(html).toContain("min-[741px]:grid-cols-3");
  expect(html).not.toContain("grid-cols-[minmax(0,0.8fr)_minmax(0,1.6fr)_minmax(0,0.8fr)]");
  expect(html).toContain("Transition");
  expect(html).toContain("Transition source · Transition");
  expect(html).toContain('data-cols="label,kind,rules,purpose"');
  expect(html).toContain('data-title-style="sans"');
  expect(html).toContain('data-section="System context and relations"');
  expect(html).toContain('data-section="Type fields"');
  expect(html).toContain("<ul");
  expect(html).not.toContain('data-badge="outline">Transition');
});

test("CatalogTypePage caps long relation columns and renders toggle button", () => {
  const context = catalogContext();
  const targetTypes = Array.from({ length: 12 }, (_, idx) => `Type ${String(idx + 1)}`);
  const entry: CatalogEntry = {
    ...sampleEntry,
    relations: targetTypes.map((target) => rel("state", "links", "forward", target, "Links")),
  };
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry }));
  expect(html).toContain("Type 5");
  expect(html).not.toContain("Type 6");
  expect(html).toContain('data-testid="type-relations-outgoing-toggle"');
  expect(html).toContain("12");
});

function fieldRows(rows: UiCollectionViewProps["data"]["rows"]): UiCollectionViewProps {
  return {
    presentation: "fields",
    views: [],
    state: { search: "", offset: 0, limit: 10, busy: false },
    allowed: [],
    onIntent: () => {},
    fields: [
      { key: "label", label: "Поле", format: "text", sortable: false },
      { key: "kind", label: "Тип поля", format: "text", sortable: false },
      { key: "rules", label: "Правила", format: "text", sortable: false },
    ],
    fieldHeading: {
      labelField: "label",
      keyField: "name",
      typeField: "kind",
      rulesField: "rules",
      testId: "catalog-fields",
    },
    data: {
      format: "row-set",
      version: "1.0.0",
      total: rows.length,
      offset: 0,
      limit: 10,
      source: { entityKind: "test.fields", id: "fixture" },
      rows,
    },
    empty: { title: "Нет полей", testId: "catalog-fields-empty" },
  };
}

test("FieldsView renders table and mobile cards when rules column is provided", () => {
  const context = makeContext({
    "ui.field-heading": (p) => createElement("div", { "data-field-heading": asStr(p.label) }, asStr(p.name)),
    "ui.badge": BadgeStub,
  });
  const raw = fieldRows([
    { id: "name", name: "name", label: "Имя", kind: "Текст", rules: ["Ключевое", "Обязательное"] },
    { id: "goal", name: "goal", label: "Цель", kind: "Текст", rules: [] },
  ]);
  const html = renderToStaticMarkup(createElement(FieldsView, { context, raw }));
  expect(html).toContain('role="table"');
  expect(html).toContain("Правила");
  expect(html).toContain('data-testid="catalog-fields-cards"');
  expect(html).toContain("Ключевое");
  expect(html).toContain("Обязательное");
  const cardsHtml = html.slice(html.indexOf('data-testid="catalog-fields-cards"'));
  expect(cardsHtml.split("Правила:").length - 1).toBe(2);
  expect(cardsHtml).toContain("—");
});

test("FieldsView preserves separator characters inside array rule entries", () => {
  const context = makeContext({
    "ui.field-heading": (p) => createElement("div", { "data-field-heading": asStr(p.label) }, asStr(p.name)),
    "ui.badge": BadgeStub,
  });
  const raw = fieldRows([{ id: "mode", name: "mode", label: "Режим", kind: "Выбор", rules: ["enum: a · b"] }]);
  const html = renderToStaticMarkup(createElement(FieldsView, { context, raw }));
  expect(html).toContain('<span data-badge="outline">enum: a · b</span>');
});

test("DiagramFrame renders engine switcher, visual divider, and mode switcher", () => {
  const context = makeContext(diagramRegistry());
  const html = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: { title: "Pipeline", format: "mermaid", source: "flowchart LR\nA-->B", engines, activeEngine: "mermaid" },
    }) as ReactElement,
  );
  expect(html).toContain('data-testid="diagram-engine-switch"');
  expect(html).toContain("LikeC4");
  expect(html).toContain("Mermaid");
  expect(html).toContain("Archify");
  expect(html).toContain('data-testid="diagram-frame-divider"');
  expect(html).toContain('data-testid="diagram-mode-switch"');
  expect(html).toContain('data-reading="mermaid"');
});

test("DiagramFrame renders code pane and error recovery pane", () => {
  const context = makeContext(diagramRegistry());
  const codeHtml = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: { title: "Pipeline", format: "mermaid", source: "flowchart LR\nA-->B", engines, mode: "code" },
    }) as ReactElement,
  );
  expect(codeHtml).toContain('data-testid="diagram-code-pane"');
  expect(codeHtml).toContain('data-code-frame="likec4"');
  const errorHtml = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: {
        title: "Pipeline",
        format: "mermaid",
        source: "broken",
        engines,
        activeEngine: "mermaid",
        error: "Syntax error on line 1",
      },
    }) as ReactElement,
  );
  expect(errorHtml).toContain('data-testid="diagram-error-pane"');
  expect(errorHtml).toContain('data-testid="diagram-error-notice"');
  expect(errorHtml).toContain('data-testid="diagram-recovery-card"');
  expect(errorHtml).toContain('data-alert="problem"');
  expect(errorHtml).toContain("Syntax error on line 1");
  expect(errorHtml).toContain('data-testid="diagram-retry"');
  expect(errorHtml).toContain('data-testid="diagram-open-code"');
  expect(errorHtml).toContain('data-testid="diagram-switch-engine"');
});

test("CatalogTypePage shows both predicates for the same related type", () => {
  const context = catalogContext();
  const entry: CatalogEntry = {
    ...sampleEntry,
    relations: [
      rel("state", "hasPart", "forward", "requirement", "Has part", "Требование"),
      rel("state", "refines", "forward", "requirement", "Refines", "Требование"),
      rel("state", "documents", "inverse", "specification", "Documents", "Спецификация"),
    ],
  };
  const html = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry }));
  expect(html).toContain("Has part · Требование");
  expect(html).toContain("Refines · Требование");
  expect(html).toContain("Documents · Спецификация");
});

test("DiagramFrame omits inline error notice when ui.toast is available and keeps raw details collapsible", () => {
  const registry = diagramRegistry();
  registry["ui.toast"] = () => null;
  const context = makeContext(registry);
  const errorHtml = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: {
        title: "Pipeline",
        format: "mermaid",
        source: "broken",
        engines,
        activeEngine: "mermaid",
        error: "Syntax error on line 1",
      },
    }) as ReactElement,
  );
  expect(errorHtml).toContain('data-testid="diagram-error-pane"');
  expect(errorHtml).not.toContain('data-testid="diagram-error-notice"');
  expect(errorHtml).toContain('data-testid="diagram-recovery-card"');
  expect(errorHtml).toContain('data-testid="diagram-error-details"');
  expect(errorHtml).toContain('data-testid="diagram-retry"');
});

test("DiagramFrame fullscreen dialog wires engine/mode/retry handlers from outer state", () => {
  const captured: { props?: UiDiagramFrameProps | undefined; size?: string | undefined } = {};
  const registry = diagramRegistry();
  registry["ui.dialog"] = (p) => {
    captured.size = asStr(p.size);
    const child = p.children as ReactElement<{ props?: UiDiagramFrameProps }> | undefined;
    captured.props = child?.props.props;
    return createElement("div", { "data-dialog": "1" }, p.trigger);
  };
  const context = makeContext(registry);
  renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: { title: "Pipeline", format: "mermaid", source: "flowchart LR\nA-->B", engines },
    }) as ReactElement,
  );
  expect(captured.size).toBe("full");
  expect(typeof captured.props?.onEngineChange).toBe("function");
  expect(typeof captured.props?.onModeChange).toBe("function");
  expect(typeof captured.props?.onRetry).toBe("function");
});

test("buildSchemaDiagramEngines generates real LikeC4, Mermaid, and Archify sources", () => {
  const result = buildSchemaDiagramEngines({
    prefix: "state",
    label: "States",
    typeLabels: new Map([["rule", "Rules"]]),
    fields: [
      { name: "name", label: "Name", kind: "Text" },
      { name: "count", label: "Count", kind: "Number" },
    ],
    relations: [rel("state", "constrains", "forward", "entity.rule", "Constrains")],
  });
  expect(result.map((e) => e.id)).toEqual(["likec4", "mermaid", "archify"]);
  expect(result[0]?.source).toContain("element entity");
  expect(result[0]?.source).toContain('state -> entity_rule "Constrains"');
  expect(result[1]?.source).toContain("erDiagram");
  expect(result[1]?.source).toContain("`Text` `Name`");
  const archify = z
    .object({ diagram_type: z.string(), entities: z.array(z.object({ id: z.string() })) })
    .parse(JSON.parse(result[2]?.source ?? "{}"));
  expect(archify.diagram_type).toBe("erd");
  expect(archify.entities.length).toBe(2);
});

test("buildSchemaDiagramEngines omits self-relationships from Archify ERD output and reports them via notice", () => {
  const result = buildSchemaDiagramEngines({
    prefix: "state",
    label: "States",
    typeLabels: new Map([["rule", "Rules"]]),
    fields: [{ name: "name", label: "Name", kind: "Text" }],
    relations: [
      rel("state", "constrains", "forward", "entity.rule", "Constrains"),
      rel("state", "supersedes", "forward", "entity.state", "Supersedes"),
    ],
  });
  const archify = JSON.parse(result[2]?.source ?? "{}") as { relationships?: { from: string; to: string }[] };
  expect(archify.relationships).toEqual([expect.objectContaining({ from: "state", to: "entity_rule" })]);
  expect(result[2]?.notice).toContain("States → States: Supersedes");
  expect(result[0]?.notice).toBeUndefined();
  expect(result[1]?.notice).toBeUndefined();
});

test("DiagramFrame renders active engine notice via ui.alert and hides it for engines without notice", () => {
  const noticeEngines = [
    { id: "mermaid", label: "Mermaid", format: "mermaid", source: "erDiagram" },
    { id: "archify", label: "Archify", format: "archify", source: "{}", notice: "state → state: Supersedes" },
  ];
  const registry = diagramRegistry();
  registry["ui.alert"] = (p) => createElement("div", { "data-alert": asStr(p.variant) }, p.children);
  const context = makeContext(registry);
  const archifyHtml = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: {
        title: "Schema",
        format: "mermaid",
        source: "erDiagram",
        engines: noticeEngines,
        activeEngine: "archify",
      },
    }) as ReactElement,
  );
  expect(archifyHtml).toContain('data-testid="diagram-engine-notice"');
  expect(archifyHtml).toContain('data-alert="warning"');
  expect(archifyHtml).toContain("state → state: Supersedes");

  const mermaidHtml = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: {
        title: "Schema",
        format: "mermaid",
        source: "erDiagram",
        engines: noticeEngines,
        activeEngine: "mermaid",
      },
    }) as ReactElement,
  );
  expect(mermaidHtml).not.toContain('data-testid="diagram-engine-notice"');
});

test("DiagramFrame hides engine switch and divider for single-engine callers", () => {
  const context = makeContext(diagramRegistry());
  const html = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: { title: "Single", format: "mermaid", source: "flowchart LR\nA-->B" },
    }) as ReactElement,
  );
  expect(html).not.toContain('data-testid="diagram-engine-switch"');
  expect(html).not.toContain('data-testid="diagram-frame-divider"');
  expect(html).toContain('data-testid="diagram-mode-switch"');
});

test("DiagramFrame honors defaultEngine without locking controlled selection", () => {
  const context = makeContext(diagramRegistry());
  const html = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: {
        title: "Defaulted",
        format: "mermaid",
        source: "flowchart LR\nA-->B",
        engines,
        defaultEngine: "mermaid",
      },
    }) as ReactElement,
  );
  expect(html).toContain('data-testid="diagram-engine-switch" data-value="mermaid"');
  expect(html).toContain('data-testid="diagram-frame-divider"');
  expect(html).toContain('data-reading="mermaid"');
});

test("CatalogTypePage passes multi-engine schemaDiagrams to DiagramFrame", () => {
  const schemaDiagrams = buildSchemaDiagramEngines({
    prefix: "state",
    label: "States",
    typeLabels: new Map([["rule", "Rules"]]),
    fields: [{ name: "name", label: "Name", kind: "Text" }],
    relations: [rel("state", "constrains", "forward", "entity.rule", "Constrains")],
  });
  const captured: UiDiagramFrameProps[] = [];
  const context = catalogContext({
    "ui.schema-view": fixtureComponent(SchemaViewPlugin),
    "ui.diagram-frame": fixtureProps<UiDiagramFrameProps>(
      () => createElement("div", { "data-testid": "stub-diagram-frame" }),
      captured,
    ),
  });
  const html = renderToStaticMarkup(
    createElement(CatalogTypePage, { context, entry: { ...sampleEntry, schemaDiagrams } }),
  );
  expect(html).toContain('data-testid="stub-diagram-frame"');
  expect(captured[0]?.defaultEngine).toBe("mermaid");
  expect(captured[0]?.engines?.map((e) => e.id)).toEqual(["likec4", "mermaid", "archify"]);
});

test("DiagramFrame puts export and fullscreen in header and renders mobile ChoiceMenu", () => {
  const registry = diagramRegistry();
  registry["ui.choice-menu"] = (p) =>
    createElement("div", { "data-testid": asStr(p.testId), "data-value": asStr(p.value) }, asStr(p.label));
  registry["ui.dropdown-menu"] = (p) => createElement("div", { "data-testid": asStr(p.testId) }, p.trigger);
  const context = makeContext(registry);
  const html = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context,
      props: {
        title: "Pipeline",
        format: "mermaid",
        source: "flowchart LR\nA-->B",
        engines,
        defaultEngine: "mermaid",
        defaultZoom: "fit",
        hideTitle: true,
      },
    }) as ReactElement,
  );
  const headerStart = html.indexOf('data-testid="diagram-frame-header"');
  const zoomStart = html.indexOf("dg-zoom-box");
  expect(headerStart).toBeGreaterThan(-1);
  expect(zoomStart).toBeGreaterThan(headerStart);
  const headerHtml = html.slice(headerStart, zoomStart);
  expect(headerHtml).not.toContain(">Pipeline<");
  expect(html).toContain('data-diagram-mode="fit"');
  expect(headerHtml).toContain('data-testid="diagram-engine-menu"');
  expect(headerHtml).toContain('data-testid="diagram-engine-switch"');
  expect(headerHtml).toContain('data-testid="diagram-export-trigger"');
  expect(headerHtml).toContain('data-testid="diagram-fullscreen-trigger"');
});

for (const [label, target, relation, field, kind] of [
  ["Architecture decisions", "Milestones", "Applies to", "Decision reason", "Text"],
  ["Архитектурные решения", "Вехи", "Относится к", "Причина решения", "Текст"],
] as const) {
  test(`Schema diagram localizes visible labels across engines: ${label}`, () => {
    const diagrams = buildSchemaDiagramEngines({
      prefix: "decision",
      label: label,
      typeLabels: new Map([["milestone", target]]),
      fields: [{ name: "decision_reason", label: field, kind: kind }],
      relations: [rel("decision", "applies_to", "forward", "entity.milestone", relation)],
    });
    for (const diagram of diagrams) {
      for (const value of [label, target, relation, field, kind]) expect(diagram.source).toContain(value);
      expect(diagram.source).not.toMatch(/decision_reason|applies_to|\btext\b/);
    }
    expect(diagrams.find(({ id }) => id === "mermaid")?.source).toContain(`decision["${label}"]`);
    expect(diagrams.find(({ id }) => id === "mermaid")?.source).toContain("decision o|..o{ entity_milestone");
  });
}

test("DiagramFrame fit mode emits static max-height class for Tailwind v4", () => {
  const html = renderToStaticMarkup(
    createElement(DiagramFrame, {
      context: makeContext(diagramRegistry()),
      props: {
        title: "Dependencies",
        format: "mermaid",
        source: "flowchart LR\nA-->B",
        defaultZoom: "fit",
        hideTitle: true,
      },
    }) as ReactElement,
  );
  expect(html).toContain(
    "[--diagram-svg-max-height:min(calc(72vh_-_2.5rem),var(--diagram-nat-h,calc(72vh_-_2.5rem)))]",
  );
});

test("Schema diagram resolves disabled target plugin labels across Archify, Mermaid, and LikeC4", () => {
  const diagrams = buildSchemaDiagramEngines({
    prefix: "use-case",
    label: "Сценарии использования",
    typeLabels: new Map([["feature", "Фича"]]),
    fields: [{ name: "name", label: "Название", kind: "Текст" }],
    relations: [rel("use-case", "implements", "inverse", "feature", "Реализуется")],
  });
  for (const diagram of diagrams) {
    expect(diagram.source).toContain("Фича");
    expect(diagram.source).toContain("Сценарии использования");
    expect(diagram.source).toContain("Реализуется");
  }
  const archify = JSON.parse(diagrams.find(({ id }) => id === "archify")?.source ?? "{}") as {
    entities: { id: string; label: string }[];
  };
  expect(archify.entities.find((e) => e.id === "feature")?.label).toBe("Фича");
});

test("repository schema shows only public targets with Russian labels across engines", () => {
  expect(pullRequestPackage.madarch.locales.ru.title).toBe(pullRequestRu.title);
  expect(presetRu["section-pull-request"]).toBe(pullRequestRu.menu);
  expect(repositoryRu["rel-pr-repository:inverse"]).toBe(pullRequestRu["rel-pr-repository:inverse"]);
  const diagrams = buildSchemaDiagramEngines({
    prefix: "repository",
    label: "Репозитории",
    typeLabels: new Map([["pull-request", pullRequestRu.menu]]),
    fields: [],
    relations: [
      rel("repository", "code.contains", "forward", "gitlink", "Contains"),
      rel("repository", "pr-repository", "inverse", "pull-request", pullRequestRu["rel-pr-repository:inverse"]),
    ],
  });
  for (const diagram of diagrams) {
    expect(diagram.source).toContain("Запрос на слияние");
    expect(diagram.source).toContain("Содержит запрос на слияние");
    expect(diagram.source).not.toMatch(/gitlink|Pull Request/);
  }
});

test("CatalogTypePage shows owner guidance only when the schema has a guide", () => {
  const context = catalogContext();
  const regular = renderToStaticMarkup(createElement(CatalogTypePage, { context, entry: sampleEntry }));
  const withGuide = renderToStaticMarkup(
    createElement(CatalogTypePage, {
      context,
      entry: {
        ...sampleEntry,
        authoringGuide: {
          hints: { "labels[].label": "Write an observable action" },
          avoid: ["Do not list files", "Do not name internal packages"],
          example: "Reader opens the report; service displays the result.",
        },
      },
    }),
  );
  expect(regular).not.toContain("catalog-authoring-guide");
  expect(withGuide).toContain("catalog-authoring-guide");
  expect(withGuide).toContain("labels[].label");
  expect(withGuide).toContain("Do not list files");
  expect(withGuide).toContain("Reader opens the report");
});
