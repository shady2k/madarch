import assert from "node:assert/strict";
import { test } from "bun:test";
import { validateField, type EntitySchema } from "../packages/entity-runtime/src/schema.ts";

const schema: EntitySchema = {
  prefix: "widget",
  catalogId: "widget",
  kind: "Widget",
  title: "Widget",
  menu: "Widgets",
  titleField: "name",
  key: ["name"],
  relations: { out: [], in: [] },
  fields: {
    name: { type: "text" },
    tags: { type: "text-list" },
    total: { type: "bigint" },
    entries: {
      type: "record-list",
      recordFields: { count: { type: "integer" }, note: { type: "text", nullable: true } },
    },
  },
};

test("field validation preserves scalar and nested record constraints", () => {
  assert.doesNotThrow(() => {
    validateField(schema, "total", "9007199254740993");
  });
  assert.throws(() => {
    validateField(schema, "total", Number.MAX_SAFE_INTEGER + 1);
  }, /Invalid field: total/);
  assert.doesNotThrow(() => {
    validateField(schema, "entries", [{ count: 1 }, { count: 2, note: null }]);
  });
  for (const entry of [{}, { count: "1" }, { count: 2, extra: true }]) {
    assert.throws(() => {
      validateField(schema, "entries", [entry]);
    }, /Invalid field: entries/);
  }
});

test("field validation rejects holes in text and record lists", () => {
  assert.throws(() => {
    validateField(schema, "tags", new Array<string>(1));
  }, /Invalid field: tags/);
  assert.throws(() => {
    validateField(schema, "entries", new Array<{ count: number }>(1));
  }, /Invalid field: entries/);
});
