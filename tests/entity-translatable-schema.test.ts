import assert from "node:assert/strict";
import { it } from "node:test";
import { schemaView, validateSchema, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";
import { schema as documentSchema } from "../plugins/entity/document/src/schema.ts";

const base = (fields: EntitySchema["fields"], key = ["identifier"]): EntitySchema => ({
  prefix: "widget",
  catalogId: "acme.widget",
  kind: "acme.widget",
  title: "Widget",
  menu: "Widgets",
  titleField: "identifier",
  key,
  fields,
  relations: { out: [], in: [] },
});

void it("publishes only owner-declared text fields as translatableFields", () => {
  const fields = {
    identifier: { type: "text" as const },
    title: { type: "text" as const, translatable: true as const },
    body: { type: "text" as const, translatable: true as const },
    status: { type: "text" as const },
  };
  const view = schemaView(validateSchema(base(fields)));
  assert.deepEqual(view.translatableFields, ["title", "body"]);
  assert.deepEqual(schemaView(validateSchema(documentSchema)).translatableFields, ["title", "content"]);
});

void it("rejects translatable declarations on key and non-text fields", () => {
  const keyed = base({ identifier: { type: "text", translatable: true } });
  assert.throws(() => validateSchema(keyed), /Invalid field: identifier/);
  const list = base({ identifier: { type: "text" }, tags: { type: "text-list", translatable: true } });
  assert.throws(() => validateSchema(list), /Invalid field: tags/);
  const enumeration = base({
    identifier: { type: "text" },
    kind: { type: "value-set-value", values: ["a"], translatable: true },
  });
  assert.throws(() => validateSchema(enumeration), /Invalid field: kind/);
});

void it("defaults translatableFields to empty when no field opts in", () => {
  const view = schemaView(validateSchema(base({ identifier: { type: "text" }, status: { type: "text" } })));
  assert.deepEqual(view.translatableFields, []);
});
