import assert from "node:assert/strict";
import { test } from "bun:test";
import { checkStatusSnapshot } from "../packages/entity-runtime/src/schema.ts";
import { schema } from "../plugins/entity/research/src/schema.ts";

const completed = {
  status: "completed",
  findings: "Evidence reviewed",
  sources: ["https://example.com/report"],
  researchedAt: "2027-01-01",
};

type Snapshot = Omit<typeof completed, "researchedAt"> & { researchedAt: string | null };
const validate = (next: Snapshot, current?: Snapshot) => () => {
  checkStatusSnapshot(schema, next, current);
};

test("completed research requires dated, nonempty evidence", () => {
  assert.doesNotThrow(validate(completed));
  assert.throws(validate({ ...completed, findings: " " }), /non-empty field "findings"/);
  assert.throws(validate({ ...completed, sources: [" "] }), /non-empty field "sources"/);
  assert.throws(validate({ ...completed, researchedAt: null }), /non-empty field "researchedAt"/);
});

test("completed research can be superseded without changing its frozen fields", () => {
  const next = { ...completed, status: "superseded" };
  assert.doesNotThrow(validate(next, completed));
  assert.throws(validate({ ...next, status: "draft" }, completed), /cannot transition/);
  assert.throws(validate({ ...next, findings: "Changed" }, completed), /cannot modify field/);
});
