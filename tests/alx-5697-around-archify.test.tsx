import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { installLocalization } from "../packages/contracts/i18n/src/index.ts";
import type { UiComponentContext, UiDiagramFrameProps, UiObjectModel } from "../packages/contracts/ui/src/index.ts";
import { buildAroundDiagramEngines } from "../plugins/page/object/src/around-diagram.ts";
import { ObjectRelationsDiagram } from "../plugins/page/object/src/around.tsx";
import { renderArchifyDocument } from "../plugins/renderer/archify/src/engine.ts";

interface CapturedFrame {
  props?: UiDiagramFrameProps;
}

interface ArchifyDoc {
  schema_version: number;
  diagram_type: string;
  meta: { title: string; subtitle: string; locale: string };
  components: { id: string; label: string; pos: [number, number] }[];
  connections: { id: string; from: string; to: string; route: string }[];
}

function mockContext(capture?: CapturedFrame): UiComponentContext {
  return {
    signal: new AbortController().signal,
    operations: [
      {
        name: "file.list",
        entityKind: "code.file",
        schemaOperation: "file.schema",
        collection: { space: "Entities", label: "Файлы", columns: ["name"] },
      },
      {
        name: "use_case.list",
        entityKind: "product.use-case",
        schemaOperation: "use_case.schema",
        collection: { space: "Entities", label: "Сценарии", columns: ["name"] },
      },
    ],
    invoke: () => Promise.resolve(undefined),
    hasReactComponent: (id) => id === "ui.diagram-frame",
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
    translate: (_ns, dicts, key, values) => {
      const ru = (dicts as Record<string, Record<string, string>>).ru ?? {};
      const tpl = ru[key] ?? key;
      return tpl.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(values?.[k] ?? `{{${k}}}`));
    },
    format: (v) => String(v),
  } as Parameters<typeof installLocalization>[0]);
}

test("buildAroundDiagramEngines builds archify, mermaid, likec4 with distinct nodes for self-relations", () => {
  installRuLocale();
  try {
    const engines = buildAroundDiagramEngines("Оформление заказа", "Диаграмма связей", [
      { direction: "in", label: "Сценарии", count: 2 },
      { direction: "out", label: "Сценарии", count: 1 },
      { direction: "out", label: "Файлы", count: 4 },
    ]);
    assert.deepEqual(
      engines.map((e) => e.id),
      ["archify", "mermaid", "likec4"],
    );
    const archifyEngine = engines[0];
    assert.ok(archifyEngine, "archify engine must be present");
    const doc = JSON.parse(archifyEngine.source) as ArchifyDoc;
    assert.equal(doc.schema_version, 1);
    assert.equal(doc.diagram_type, "architecture");
    assert.equal(doc.meta.title, "Диаграмма связей");
    assert.equal(doc.meta.locale, "ru");
    assert.equal(doc.meta.subtitle, "Узлы: 4 · Связи: 3");
    assert.equal(new Set(doc.components.map((c) => c.id)).size, 4);
    assert.deepEqual(doc.connections[0], { id: "e0", from: "g0", to: "center", route: "auto" });
    assert.deepEqual(doc.connections[1], { id: "e1", from: "center", to: "g1", route: "auto" });
  } finally {
    installLocalization(undefined);
  }
});

test("renderArchifyDocument renders RU around graph with incoming, outgoing, and self-relations", async () => {
  installRuLocale();
  try {
    const engines = buildAroundDiagramEngines("Оформление заказа", "Диаграмма связей", [
      { direction: "in", label: "Сценарии", count: 2 },
      { direction: "out", label: "Сценарии", count: 1 },
      { direction: "out", label: "Файлы", count: 4 },
    ]);
    const archifyEngine = engines[0];
    assert.ok(archifyEngine);
    const doc = JSON.parse(archifyEngine.source) as Record<string, unknown>;
    const rendered = await renderArchifyDocument(doc);
    assert.ok(rendered.svg?.includes("<svg"), "Archify renderer must produce SVG");
    assert.ok(rendered.html.includes("Оформление заказа"));
  } finally {
    installLocalization(undefined);
  }
});

test("ObjectRelationsDiagram renders nothing when empty and uses archify default engine when related", () => {
  const capture: CapturedFrame = {};
  const context = mockContext(capture);
  assert.equal(renderToStaticMarkup(createElement(ObjectRelationsDiagram, { context, model: makeModel([]) })), "");
  const html = renderToStaticMarkup(
    createElement(ObjectRelationsDiagram, {
      context,
      model: makeModel([
        { direction: "out", key: "uses", target: { entityKind: "code.file", id: "f-1" }, label: "index.ts" },
        { direction: "in", key: "calls", target: { entityKind: "product.use-case", id: "uc-2" }, label: "Оплата" },
      ]),
    }),
  );
  assert.match(html, /data-around-diagram="1"/);
  assert.match(html, /data-diagram-frame="archify"/);
  assert.match(html, /data-engine-count="3"/);
  assert.ok(capture.props);
  assert.equal(capture.props.format, "archify");
  assert.equal(capture.props.defaultEngine, "archify");
});
