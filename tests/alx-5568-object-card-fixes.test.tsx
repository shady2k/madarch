import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiObjectBinding,
  UiObjectModel,
  UiRecordSummaryProps,
} from "../packages/contracts/ui/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import RecordSummaryPlugin from "../plugins/ui/record-summary/src/browser.tsx";
import { resolveScope, withOperations } from "./wiki-data-operations.ts";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

const stubs = new Map<string, (props: Record<string, unknown>) => ReactNode>([
  ["ui.page-header", (p) => createElement("h3", null, str(p.title))],
  ["ui.stack", (p) => createElement("div", { "data-stack": "1" }, p.children as ReactNode)],
  ["ui.reading-content", (p) => createElement("div", { "data-reading": str(p.format), "data-source": str(p.source) })],
  [
    "ui.definition-list",
    (p) =>
      createElement(
        "dl",
        null,
        (p.items as { id: string; label: ReactNode; value: ReactNode }[]).map((item) =>
          createElement("div", { key: item.id, "data-field": item.id }, item.label, item.value),
        ),
      ),
  ],
  ["ui.field-heading", (p) => createElement("span", { "data-field-heading": str(p.label), "data-type": str(p.type) })],
]);

function makeContext(overrides: Partial<UiComponentContext> = {}): UiComponentContext {
  return {
    instanceId: "test-alx-5568",
    componentId: "page.object",
    signal: new AbortController().signal,
    operations: [],
    invoke: () => Promise.resolve({}),
    renderBlock: () => document.createElement("div"),
    renderComponent: () => Promise.resolve(document.createElement("div")),
    hasReactComponent: (id) => stubs.has(id),
    component: ((id: string) => stubs.get(id) ?? (() => null)) as UiComponentContext["component"],
    ...overrides,
  };
}

test("use-case declares bodyFields for two-column entity page layout", () => {
  const fields = useCaseSchema.presentation.bodyFields.map((entry) => [entry.field, entry.format]);
  assert.deepEqual(fields, [
    ["goal", "markdown"],
    ["preconditions", "markdown"],
    ["steps", "step-list"],
    ["alternativeFlows", "markdown"],
    ["postconditions", "markdown"],
    ["participants", "label-list"],
  ]);
});

test("BodyRegion renders label-list and step-list as readable markdown instead of raw JSON", () => {
  const participants = JSON.stringify([
    { id: "user", label: "Пользователь" },
    { id: "sys", label: "madarch" },
  ]);
  const steps = JSON.stringify([
    { id: "s2", order: 2, from: "sys", to: "user", label: "Показывает карточку" },
    { id: "s1", order: 1, from: "user", to: "sys", label: "Открывает сценарий", note: "По прямой ссылке" },
  ]);
  const model: UiObjectModel = {
    ref: { entityKind: "doc.use-case", id: "uc-create-use-case" },
    owner: "use-case",
    revision: 1,
    schema: {
      entityType: "use-case",
      kind: "doc.use-case",
      titleField: "name",
      fieldRules: {},
      bodyFields: [],
      acceptsBlocks: true,
    },
    title: "Создать сценарий",
    properties: {},
    body: [
      { kind: "value", id: "participants", format: "label-list", value: participants },
      { kind: "value", id: "steps", format: "step-list", value: steps, sequenceParticipants: participants },
    ],
    relations: [],
  };
  const binding = {
    owner: "use-case",
    collection: { label: "Use cases", locales: { en: {}, ru: {} } },
  } as unknown as UiObjectBinding;
  const html = renderToStaticMarkup(createElement(BodyRegion, { context: makeContext(), model, binding }));
  assert.doesNotMatch(html, /\[\{&quot;id&quot;/);
  assert.match(html, /- Пользователь/);
  assert.match(html, /- madarch/);
  assert.match(html, /1\. Пользователь → madarch: Открывает сценарий — По прямой ссылке/);
  assert.match(html, /2\. madarch → Пользователь: Показывает карточку/);
});

test("RecordSummary omits technical field type badge on view", () => {
  const props: UiRecordSummaryProps = {
    items: [{ id: "identifier", label: "Идентификатор", value: "UC-1", type: "text", fieldKey: "identifier" }],
  };
  const html = renderToStaticMarkup(createElement(RecordSummaryPlugin, { context: makeContext(), props }));
  assert.match(html, /data-field-heading="Идентификатор"/);
  assert.match(html, /data-type=""/);
});

test("entity-runtime get enriches outgoing relations with human-readable label and targetType", async () => {
  await withOperations(
    [
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["software-system", entitySoftwareSystem, createEntitySoftwareSystem({ resolveScope })],
    ],
    async (invoke) => {
      const system = await invoke<{ value: { entity: { id: string } } }>("software-system.create", {
        requestId: "sys-1",
        name: "madarch",
      });
      const uc = await invoke<{ value: { entity: { id: string } } }>("use-case.create", {
        requestId: "uc-1",
        ownerId: system.value.entity.id,
        name: "Создать сценарий",
        goal: "Создать use-case",
        participants: JSON.stringify([{ id: "u", label: "Пользователь", targetRef: system.value.entity.id }]),
      });
      const detail = await invoke<{
        outgoing: { relationType: string; toId: string; targetType?: string; label?: string }[];
      }>("use-case.get", { id: uc.value.entity.id });
      const edge = detail.outgoing.find((item) => item.relationType === "doc.use-case-system");
      assert.ok(edge);
      assert.equal(edge.toId, system.value.entity.id);
      assert.equal(edge.targetType, "software-system");
      assert.equal(edge.label, "madarch");
    },
  );
});
