import assert from "node:assert/strict";
import { test } from "node:test";
import { validateDiagramFields } from "../plugins/entity/use-case/src/diagram-fields.ts";

const actor = { id: "actor", label: "Actor", targetRef: "role:actor" };
const step = { id: "read", label: "Read", order: 0 };
const valid = { goal: "Read a value", participants: JSON.stringify([actor]) };

void test("use-case diagram fields accept optional steps and validate only supplied patch fields", () => {
  assert.doesNotThrow(() => {
    validateDiagramFields(valid, undefined);
  });
  assert.doesNotThrow(() => {
    validateDiagramFields({ patch: { steps: null } }, "patch");
  });
  assert.doesNotThrow(() => {
    validateDiagramFields({ patch: { steps: JSON.stringify([step]) } }, "patch");
  });
  assert.throws(() => {
    validateDiagramFields({ patch: { goal: undefined } }, "patch");
  }, /nonblank goal/);
  assert.throws(() => {
    validateDiagramFields({ patch: { steps: false } }, "patch");
  }, /JSON array encoded as text/);
});

const failures = [
  [{ participants: "{" }, /participants must contain valid JSON/],
  [{ participants: "{}" }, /Invalid participants entries/],
  [{ participants: "[]" }, /primary participant/],
  [{ participants: JSON.stringify([{ ...actor, targetRef: " " }]) }, /nonblank targetRef/],
  [{ participants: JSON.stringify([actor, actor]) }, /Duplicate participants IDs/],
  [{ steps: JSON.stringify([{ ...step, from: "actor" }]) }, /Invalid steps entries/],
  [{ steps: JSON.stringify([{ ...step, order: Number.MAX_SAFE_INTEGER + 1 }]) }, /Invalid steps entries/],
  [{ steps: JSON.stringify([step, step]) }, /Duplicate steps IDs/],
  [{ steps: JSON.stringify([step, { ...step, id: "write" }]) }, /Duplicate step order/],
] as const;

void test("use-case diagram fields distinguish malformed JSON, invalid entries and duplicates", () => {
  for (const [overrides, error] of failures) {
    assert.throws(() => {
      validateDiagramFields({ ...valid, ...overrides }, undefined);
    }, error);
  }
});
