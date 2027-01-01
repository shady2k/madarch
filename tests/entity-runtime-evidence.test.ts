import assert from "node:assert/strict";
import { test } from "bun:test";
import { parseEvidence, record, sameProps, splitProvenance } from "../packages/entity-runtime/src/schema.ts";

const anchor = {
  source: "repo",
  path: "README.md",
  commitSha: "fixture-commit",
  digest: "fixture-digest",
  verifiedAt: "2027-01-01T00:00:00Z",
  lineStart: 2,
  lineEnd: 4,
};

test("evidence retains text and clones structured JSON metadata", () => {
  assert.equal(parseEvidence(" cited text "), " cited text ");
  assert.throws(() => parseEvidence("  "), /Expected string/);
  const evidence = { ...anchor, metadata: { lines: [2, 4] } };
  const parsed = parseEvidence(evidence);
  assert.deepEqual(parsed, evidence);
  assert.notEqual(parsed, evidence);
  if (typeof parsed !== "string") assert.notEqual(parsed.metadata, evidence.metadata);
});

test("evidence rejects invalid line bounds and non-JSON metadata", () => {
  assert.throws(() => parseEvidence({ ...anchor, lineEnd: Number.MAX_SAFE_INTEGER + 1 }), /Invalid evidence/);
  assert.throws(() => parseEvidence({ ...anchor, metadata: { checked: new Date(0) } }), /Invalid evidence/);
});

test("evidence equality uses source location and ignores re-verification metadata", () => {
  const existing = { evidence: anchor };
  const refreshed = { evidence: { ...anchor, verifiedAt: "2027-01-02T00:00:00Z", metadata: true } };
  assert.ok(sameProps(existing, refreshed, ["evidence"]));
  assert.ok(!sameProps(existing, { evidence: { ...anchor, lineEnd: 5 } }, ["evidence"]));
});

test("provenance parsing preserves field overrides and stable errors", () => {
  const input = { title: "Widget", evidence: anchor, verifiedAt: "draft label", fillMode: "agent" };
  const schema = { fields: { verifiedAt: { type: "text" as const } } };
  assert.equal(record(input), input);
  assert.deepEqual(splitProvenance(input, schema), {
    fields: { title: "Widget", verifiedAt: "draft label" },
    prov: { evidence: anchor, fillMode: "agent" },
  });
  assert.throws(() => splitProvenance(input), /Invalid verifiedAt/);
  assert.throws(() => splitProvenance({ validFrom: null }), /Invalid validFrom/);
  assert.throws(() => splitProvenance({ fillMode: "manual" }), /Invalid fillMode/);
  assert.throws(() => record([]), /Expected object/);
});
