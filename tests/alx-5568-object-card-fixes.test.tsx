import { fixtureProps, fixtureUiContext } from "../test-support/ui-fixture-component.ts";
import {
  defineEntityTestOperation,
  entityDetailWithEdgesReply,
  entityTestOperations,
} from "../test-support/entity-test-operations.ts";
import assert from "node:assert/strict";
import { test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  UiComponentContext,
  UiObjectBinding,
  UiObjectModel,
  UiRecordSummaryProps,
  UiDefinitionListProps,
  UiFieldHeadingProps,
  UiPageHeaderProps,
  UiReadingContentProps,
  UiStackProps,
} from "../packages/contracts/ui/src/index.ts";
import { createEntitySoftwareSystem, entitySoftwareSystem } from "../plugins/entity/software-system/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { BodyRegion } from "../plugins/page/object/src/regions.tsx";
import RecordSummaryPlugin from "../plugins/ui/record-summary/src/browser.tsx";
import { resolveScope, withOperationsApi } from "./wiki-data-operations.ts";

const stubs = {
  "ui.page-header": fixtureProps<UiPageHeaderProps>((p) => createElement("h3", null, p.title)),
  "ui.stack": fixtureProps<UiStackProps>((p) => createElement("div", { "data-stack": "1" }, p.children)),
  "ui.reading-content": fixtureProps<UiReadingContentProps>((p) =>
    createElement("div", { "data-reading": p.format, "data-source": p.source }),
  ),
  "ui.definition-list": fixtureProps<UiDefinitionListProps>((p) =>
    createElement(
      "dl",
      null,
      p.items.map((item) => createElement("div", { key: item.id, "data-field": item.id }, item.label, item.value)),
    ),
  ),
  "ui.field-heading": fixtureProps<UiFieldHeadingProps>((p) =>
    createElement("span", { "data-field-heading": p.label, "data-type": p.type ?? "" }),
  ),
};

const useCase = {
  ...entityTestOperations("use-case"),
  get: defineEntityTestOperation("use-case.get", entityDetailWithEdgesReply),
};

function makeContext(): UiComponentContext {
  return fixtureUiContext(stubs, { instanceId: "test-alx-5568", componentId: "page.object" }, () => null);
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

const binding: UiObjectBinding = {
  owner: "use-case",
  entityKind: "doc.use-case",
  listOperation: useCase.list.name,
  detail: { operation: useCase.get.name, idField: "id", inputField: "id" },
  collection: { space: "Documents", label: "Use cases", columns: ["name"], locales: { en: {}, ru: {} } },
  canUpdate: false,
};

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
  const sysId = "software-system-1";
  const ucId = "use-case-1";
  const at = "2026-12-20T00:00:00.000Z";
  await withOperationsApi(
    [
      ["use-case", entityUseCase, createEntityUseCase({ resolveScope })],
      ["software-system", entitySoftwareSystem, createEntitySoftwareSystem({ resolveScope })],
    ],
    async (api) => {
      const detail = await useCase.get.call(api, { id: ucId });
      const edge = detail.outgoing.find((item) => item.relationType === "doc.use-case-system");
      assert.ok(edge);
      assert.equal(edge.toId, sysId);
      assert.equal(edge.targetType, "software-system");
      assert.equal(edge.label, "madarch");
    },
    [
      {
        id: `node:${sysId}`,
        validFrom: at,
        fact: {
          kind: "node",
          value: {
            id: sysId,
            entityType: "software-system",
            name: "madarch",
            version: 1,
            createdAt: at,
            updatedAt: at,
          },
        },
      },
      {
        id: `node:${ucId}`,
        validFrom: at,
        fact: {
          kind: "node",
          value: {
            id: ucId,
            entityType: "use-case",
            name: "Создать сценарий",
            goal: "Создать use-case",
            participants: JSON.stringify([{ id: "u", label: "Пользователь", targetRef: sysId }]),
            version: 1,
            createdAt: at,
            updatedAt: at,
          },
        },
      },
      {
        id: "edge:use-case-sys-1",
        validFrom: at,
        fact: {
          kind: "edge",
          value: {
            id: "use-case-sys-1",
            relationType: "doc.use-case-system",
            fromId: ucId,
            toId: sysId,
            active: true,
            version: 1,
            createdAt: at,
            updatedAt: at,
          },
        },
      },
    ],
  );
});
