import assert from "node:assert/strict";
import { test } from "node:test";
import type { UiComponentContext } from "../packages/contracts/ui/src/index.ts";
import {
  resolveEntityTitle,
  shortenTitle,
  validateSchema,
  type EntitySchema,
} from "../packages/entity-runtime/src/schema.ts";
import { schema as requirementSchema } from "../plugins/entity/requirement/src/schema.ts";
import { schema as ruleSchema } from "../plugins/entity/rule/src/schema.ts";
import { loadObjectModel } from "../plugins/page/object/src/model.ts";

const SCHEMA_RAW = {
  kind: "doc.requirement",
  entityType: "requirement",
  titleField: "title",
  fields: ["identifier", "title", "statement"],
  fieldRules: {
    identifier: { type: "text" },
    title: { type: "text", nullable: true },
    statement: { type: "text" },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "statement", format: "text" }],
  },
};

function makeContext(entity: Record<string, unknown>): UiComponentContext {
  const detail = {
    idField: "id",
    inputField: "id",
    entityField: "entity",
    titleField: "title",
    operation: "requirement.get",
  };
  const collection = {
    space: "Entities",
    label: "Requirements",
    columns: ["title", "identifier"],
    schemaOperation: "requirement.schema",
    titleField: "title",
    detail,
  };
  const operations = [
    { name: "requirement.schema", owner: "requirement", entityKind: "doc.requirement", objectRole: "schema" },
    { name: "requirement.get", owner: "requirement", entityKind: "doc.requirement", objectRole: "detail" },
    { name: "requirement.list", owner: "requirement", entityKind: "doc.requirement", objectRole: "rows", collection },
  ] as unknown as UiComponentContext["operations"];
  return {
    operations,
    props: {},
    component: () => () => null,
    invoke: (name: string) =>
      Promise.resolve(name === "requirement.schema" ? SCHEMA_RAW : { entity, outgoing: [], incoming: [] }),
  } as unknown as UiComponentContext;
}

void test("requirement and rule declare separate nullable title and statement bodyField", () => {
  for (const s of [requirementSchema, ruleSchema]) {
    validateSchema(s);
    assert.equal(s.titleField, "title");
    assert.deepEqual(s.fields.title, { type: "text", nullable: true });
    assert.ok(s.authoringGuide.includes("title") && s.authoringGuide.includes("statement"));
    assert.deepEqual(s.presentation.bodyFields, [{ field: "statement", format: "text" }]);
    assert.equal(s.locales.en["field-title"], "Title");
    assert.equal(s.locales.ru["field-title"], "Название");
  }
});

void test("resolveEntityTitle uses explicit title and falls back to shortened bodyField for legacy records", () => {
  const s = requirementSchema as unknown as EntitySchema;
  assert.equal(
    resolveEntityTitle(s, { identifier: "FR-001", title: "Short title", statement: "Full long statement text." }),
    "Short title",
  );
  const long =
    "The system must preserve every architectural constraint across reloads, restarts, and plugin updates without losing traceability.";
  const fallback = resolveEntityTitle(s, { identifier: "FR-001", statement: long });
  assert.ok(fallback.length <= 80 && fallback.endsWith("…"));
  assert.equal(shortenTitle("Short statement"), "Short statement");
});

void test("loadObjectModel renders distinct title and statement", async () => {
  const entity = {
    id: "req-1",
    entityType: "requirement",
    identifier: "FR-001",
    title: "Fast writes",
    statement: "Writes finish in under 100ms.",
  };
  const loaded = await loadObjectModel(
    makeContext(entity),
    { entityKind: "doc.requirement", id: "req-1" },
    new AbortController().signal,
  );
  assert.equal(loaded.model.title, "Fast writes");
  assert.deepEqual(loaded.model.body, [
    { kind: "value", id: "statement", format: "text", value: "Writes finish in under 100ms." },
  ]);
});

void test("loadObjectModel deduplicates short legacy statement and shortens long legacy statement", async () => {
  const ref = { entityKind: "doc.requirement", id: "req-1" };
  const signal = new AbortController().signal;
  const shortLegacy = await loadObjectModel(
    makeContext({ id: "req-1", entityType: "requirement", identifier: "FR-001", statement: "Fast writes" }),
    ref,
    signal,
  );
  assert.equal(shortLegacy.model.title, "Fast writes");
  assert.deepEqual(shortLegacy.model.body, []);
  const longText =
    "The system must preserve every architectural constraint across reloads, restarts, and plugin updates without losing traceability.";
  const longLegacy = await loadObjectModel(
    makeContext({ id: "req-1", entityType: "requirement", identifier: "FR-001", statement: longText }),
    ref,
    signal,
  );
  assert.ok(longLegacy.model.title.length <= 80 && longLegacy.model.title.endsWith("…"));
  assert.deepEqual(longLegacy.model.body, [{ kind: "value", id: "statement", format: "text", value: longText }]);
});
