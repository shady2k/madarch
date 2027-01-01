import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkEntityTitleBody, ENTITY_TITLE_BODY_RULE } from "../gates/entity-title-body.ts";

function withTempSchema(source: string, run: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-title-body-"));
  try {
    const dir = path.join(root, "plugins/entity/sample/src");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "schema.ts"), source, "utf8");
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

void test("entity/title-body-overlap gate passes on the repository", () => {
  assert.deepEqual(checkEntityTitleBody(process.cwd()), []);
});

void test("entity/title-body-overlap gate rejects direct titleField/bodyFields overlap", () => {
  withTempSchema(
    `export const schema = {
  prefix: "sample",
  titleField: "statement",
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "statement", format: "text" }],
  },
} as const;
`,
    (root) => {
      const violations = checkEntityTitleBody(root);
      assert.equal(violations.length, 1);
      const [first] = violations;
      assert.ok(first);
      assert.equal(first.rule, ENTITY_TITLE_BODY_RULE);
      assert.match(first.message, /statement/);
    },
  );
});

void test("entity/title-body-overlap gate rejects overlap via Object.freeze const reference", () => {
  withTempSchema(
    `const BODY_FIELDS = Object.freeze([{ field: "statement", format: "text" }]);
export const SAMPLE_TYPE_RULE = Object.freeze({
  prefix: "sample",
  titleField: "statement",
  presentation: Object.freeze({
    version: "1.0.0",
    bodyFields: BODY_FIELDS,
  }),
});
`,
    (root) => {
      const violations = checkEntityTitleBody(root);
      assert.equal(violations.length, 1);
      assert.equal(violations[0]?.rule, ENTITY_TITLE_BODY_RULE);
    },
  );
});

void test("entity/title-body-overlap gate rejects const identifier used in both titleField and bodyFields[].field", () => {
  withTempSchema(
    `const STATEMENT = "statement";
export const schema = {
  prefix: "sample",
  titleField: STATEMENT,
  presentation: {
    version: "1.0.0",
    bodyFields: [{ field: STATEMENT, format: "text" }],
  },
} as const;
`,
    (root) => {
      const violations = checkEntityTitleBody(root);
      const [first] = violations;
      assert.ok(first);
      assert.equal(first.rule, ENTITY_TITLE_BODY_RULE);
      assert.match(first.message, /statement/);
    },
  );
});

void test("entity/title-body-overlap gate accepts distinct titleField and bodyFields", () => {
  withTempSchema(
    `export const schema = {
  prefix: "sample",
  titleField: "title",
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "statement", format: "text" }],
  },
} as const;
`,
    (root) => {
      assert.deepEqual(checkEntityTitleBody(root), []);
    },
  );
});
