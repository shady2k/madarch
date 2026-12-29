import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext, UiDiagramFrameProps, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { archifyRenderer } from "../packages/contracts/renderer/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createArchify } from "../plugins/renderer/archify/src/index.ts";
import {
  AROUND_GROUP_COLLAPSE_THRESHOLD,
  buildAroundArchify,
  buildAroundDiagramEngines,
} from "../plugins/page/object/src/around-diagram.ts";
import { ObjectRelationsDiagram } from "../plugins/page/object/src/around.tsx";

interface CapturedFrame {
  props?: UiDiagramFrameProps;
}

interface ArchifyDoc {
  schema_version: number;
  diagram_type: string;
  meta: { title: string; subtitle: string; locale: string };
  components: { id: string; label: string }[];
  connections: { id: string; from: string; to: string; route: string; label?: string }[];
}

function mockContext(capture?: CapturedFrame): UiComponentContext {
  return {
    instanceId: "test-around",
    signal: new AbortController().signal,
    operations: [
      {
        name: "use-case.list",
        entityKind: "product.use-case",
        collection: { space: "Entities", label: "Сценарии использования", columns: ["name"] },
      },
      {
        name: "system.list",
        entityKind: "arch.system",
        collection: { space: "Entities", label: "Программные системы", columns: ["name"] },
      },
    ],
    invoke: () => Promise.resolve(undefined),
    hasReactComponent: (id: string) => id === "ui.diagram-frame",
    component: ((id: string) => {
      if (id === "ui.diagram-frame") {
        return (props: UiDiagramFrameProps) => {
          if (capture) capture.props = props;
          return createElement("div", {
            "data-diagram-frame": props.defaultEngine ?? props.format,
            "data-engine-count": String(props.engines?.length ?? 0),
          });
        };
      }
      if (id === "ui.page-header") {
        return (props: { title: string }) => createElement("h2", null, props.title);
      }
      return () => null;
    }) as UiComponentContext["component"],
  } as unknown as UiComponentContext;
}

function makeModel(relations: UiObjectModel["relations"]): UiObjectModel {
  return {
    ref: { entityKind: "product.use-case", id: "uc-1" },
    title: "Оформление заказа",
    owner: "use-case",
    schema: { fields: [] },
    fields: {},
    relations,
  } as unknown as UiObjectModel;
}

function installRuLocale(): void {
  installLocalization({
    language: () => "ru",
    languages: () => ["ru", "en"],
    select: () => undefined,
    subscribe: () => () => undefined,
    translate: (
      _ns: string,
      dicts: Readonly<Record<string, Readonly<Record<string, string>>>>,
      key: string,
      values?: Readonly<Record<string, string | number>>,
    ) => {
      const ru = dicts.ru ?? {};
      const tpl = ru[key] ?? key;
      return tpl.replace(/\{\{(\w+)\}\}/g, (_match: string, k: string) => String(values?.[k] ?? `{{${k}}}`));
    },
    format: (v: unknown) => String(v),
  } as unknown as Parameters<typeof installLocalization>[0]);
}

function sampleExpandedGroups() {
  return [
    {
      direction: "in" as const,
      label: "Сценарии использования",
      count: 2,
      relationLabel: "включает",
      items: [
        { id: "product.use-case:uc-5", label: "UC-005 Подключить Git-репозиторий" },
        { id: "product.use-case:uc-6", label: "UC-006 Заполнить граф" },
      ],
    },
    {
      direction: "out" as const,
      label: "Программные системы",
      count: 1,
      relationLabel: "относится к",
      items: [{ id: "arch.system:madarch", label: "madarch" }],
    },
  ];
}

test("buildAroundDiagramEngines expands small groups into concrete entities across likec4, mermaid, archify", () => {
  installRuLocale();
  try {
    const engines = buildAroundDiagramEngines("Оформление заказа", "Диаграмма связей", sampleExpandedGroups());
    assert.deepEqual(
      engines.map((e) => e.id),
      ["likec4", "mermaid", "archify"],
    );

    const likec4 = engines[0]?.source ?? "";
    const mermaid = engines[1]?.source ?? "";
    const archifySource = engines[2]?.source ?? "";

    for (const source of [likec4, mermaid, archifySource]) {
      assert.ok(source.includes("UC-005 Подключить Git-репозиторий"));
      assert.ok(source.includes("UC-006 Заполнить граф"));
      assert.ok(source.includes("madarch"));
      assert.ok(!source.includes("Сценарии использования · 2"));
      assert.ok(!source.includes("Программные системы · 1"));
    }

    const doc = JSON.parse(archifySource) as ArchifyDoc;
    assert.equal(doc.schema_version, 1);
    assert.equal(doc.diagram_type, "architecture");
    assert.equal(doc.meta.title, "Диаграмма связей");
    assert.equal(doc.meta.locale, "ru");
    assert.equal(doc.meta.subtitle, "Узлы: 4 · Связи: 3");
    assert.equal(new Set(doc.components.map((c) => c.id)).size, 4);
    assert.deepEqual(doc.connections[0], { id: "e0", from: "n0", to: "center", route: "auto", label: "включает" });
    assert.deepEqual(doc.connections[2], { id: "e2", from: "center", to: "n2", route: "auto", label: "относится к" });
  } finally {
    installLocalization(undefined);
  }
});

test("buildAroundDiagramEngines collapses only overloaded groups above threshold and deduplicates bidirectional entities", () => {
  installRuLocale();
  try {
    const manyItems = Array.from({ length: AROUND_GROUP_COLLAPSE_THRESHOLD + 2 }, (_, idx) => ({
      id: `code.file:f-${String(idx)}`,
      label: `src/file-${String(idx)}.ts`,
    }));
    const engines = buildAroundDiagramEngines("Оформление заказа", "Диаграмма связей", [
      {
        direction: "in",
        label: "Сценарии использования",
        count: 1,
        items: [{ id: "product.use-case:uc-2", label: "UC-002 Оплата" }],
      },
      {
        direction: "out",
        label: "Сценарии использования",
        count: 1,
        items: [{ id: "product.use-case:uc-2", label: "UC-002 Оплата" }],
      },
      {
        direction: "out",
        label: "Файлы",
        count: manyItems.length,
        items: manyItems,
      },
    ]);
    const doc = JSON.parse(engines[2]?.source ?? "{}") as ArchifyDoc;
    assert.equal(doc.components.length, 3);
    assert.equal(doc.connections.length, 3);
    assert.ok(doc.components.some((c) => c.label === "UC-002 Оплата"));
    assert.ok(doc.components.some((c) => c.label === "Файлы · 12"));
    assert.ok(!doc.components.some((c) => c.label === "src/file-0.ts"));
  } finally {
    installLocalization(undefined);
  }
});

test("renderer.archify renders the role graph with long Russian relationship labels", async () => {
  const kernel = createKernel({
    plugins: [createArchify()],
    grants: { archify: { read: [], provide: [archifyRenderer] } },
  });
  await kernel.start();
  installRuLocale();
  try {
    const source = buildAroundArchify("Владелец пространства", "Диаграмма связей", [
      {
        direction: "in",
        label: "Сценарии использования",
        count: 2,
        relationLabel: "Ответственный за подключение репозитория к рабочему пространству",
        items: [
          { id: "uc-5", label: "UC-005 Подключение репозитория" },
          { id: "uc-6", label: "UC-006 Заполнение пространства" },
        ],
      },
    ]);
    await kernel.use(archifyRenderer, async (service) => {
      const rendered = await service.render({ format: "archify", source, timeoutMs: 5000 });
      assert.equal(rendered.status, "ok", JSON.stringify(rendered.diagnostics));
      assert.doesNotMatch(rendered.html ?? "", /data-diagram-error=['"]1['"]/);
      assert.match(rendered.svg ?? "", /<svg\b/);
      assert.match(rendered.svg ?? "", /Владелец пространства/);
      assert.match(rendered.svg ?? "", /UC-005/);
      assert.match(rendered.svg ?? "", /UC-006/);
    });
  } finally {
    installLocalization(undefined);
    await kernel.stop();
  }
});

test("ObjectRelationsDiagram renders nothing when empty and passes unified likec4/mermaid/archify selector", () => {
  const capture: CapturedFrame = {};
  const context = mockContext(capture);
  assert.equal(renderToStaticMarkup(createElement(ObjectRelationsDiagram, { context, model: makeModel([]) })), "");
  const html = renderToStaticMarkup(
    createElement(ObjectRelationsDiagram, {
      context,
      model: makeModel([
        { direction: "out", key: "uses", target: { entityKind: "arch.system", id: "madarch" }, label: "madarch" },
        {
          direction: "in",
          key: "calls",
          target: { entityKind: "product.use-case", id: "uc-5" },
          label: "UC-005 Подключить Git-репозиторий",
        },
      ]),
    }),
  );
  assert.match(html, /data-around-diagram="1"/);
  assert.match(html, /data-diagram-frame="mermaid"/);
  assert.match(html, /data-engine-count="3"/);
  assert.ok(capture.props);
  assert.equal(capture.props.format, "mermaid");
  assert.equal(capture.props.defaultEngine, "mermaid");
  assert.deepEqual(
    capture.props.engines?.map((e) => e.id),
    ["likec4", "mermaid", "archify"],
  );
  assert.ok(capture.props.source.includes("UC-005 Подключить Git-репозиторий"));
  assert.ok(capture.props.source.includes("madarch"));
});

function makeIncomingFeatureContext(capture: CapturedFrame): UiComponentContext {
  return {
    ...mockContext(capture),
    props: {
      presentation: {
        namespace: "entity.feature",
        locales: {
          en: { "rel-hasPart:forward": "Has part", "rel-hasPart:inverse": "Part of" },
          ru: { "rel-hasPart:forward": "Содержит часть", "rel-hasPart:inverse": "Является частью" },
        },
      },
    },
    operations: [
      {
        name: "feature.list",
        entityKind: "product.feature",
        collection: { space: "Entities", label: "Фичи", columns: ["name"] },
      },
    ],
  } as unknown as UiComponentContext;
}

function makeIncomingFeatureModel(): UiObjectModel {
  return {
    ref: { entityKind: "product.feature", id: "feat-b" },
    title: "Фича B",
    owner: "feature",
    schema: { fields: [] },
    fields: {},
    relations: [
      { direction: "in", key: "hasPart", target: { entityKind: "product.feature", id: "feat-a" }, label: "Фича A" },
    ],
  } as unknown as UiObjectModel;
}

function assertIncomingForwardLabel(props: UiDiagramFrameProps): void {
  const engines = props.engines ?? [];
  const likec4 = engines.find((e) => e.id === "likec4")?.source ?? "";
  const mermaid = engines.find((e) => e.id === "mermaid")?.source ?? "";
  const archify = JSON.parse(engines.find((e) => e.id === "archify")?.source ?? "{}") as ArchifyDoc;
  assert.ok(likec4.includes(`n0 -> center "Содержит часть"`), likec4);
  assert.ok(!likec4.includes("Является частью"), likec4);
  assert.ok(mermaid.includes(`n0 -->|"Содержит часть"| center`), mermaid);
  assert.ok(!mermaid.includes("Является частью"), mermaid);
  const conn = archify.connections[0];
  assert.ok(conn);
  assert.equal(conn.from, "n0");
  assert.equal(conn.to, "center");
  assert.equal(conn.label, "Содержит часть");
}

test("ObjectRelationsDiagram uses forward label for incoming edge arrow across all three engines", () => {
  const capture: CapturedFrame = {};
  installRuLocale();
  try {
    renderToStaticMarkup(
      createElement(ObjectRelationsDiagram, {
        context: makeIncomingFeatureContext(capture),
        model: makeIncomingFeatureModel(),
      }),
    );
    assert.ok(capture.props);
    assertIncomingForwardLabel(capture.props);
  } finally {
    installLocalization(undefined);
  }
});
