import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { it } from "node:test";
import ts from "typescript";
import { indexedSchemas, workspaceRelationIndex } from "../apps/madarch/src/entities.ts";
import { schema as hypothesis } from "../plugins/entity/hypothesis/src/schema.ts";
import type { EntitySchema } from "../packages/entity-runtime/src/schema.ts";

const root = resolve(import.meta.dirname, "../plugins/entity");
const ids = readdirSync(root, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name)
  .sort();

function rejectEndpoints(file: string, source: string) {
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = ts.isComputedPropertyName(node.name) ? node.name.expression : node.name;
      if ((ts.isIdentifier(name) || ts.isStringLiteralLike(name)) && name.text === "endpoints") {
        throw new Error(`Legacy endpoints in ${file}`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
}

function checkTriples(rules: typeof indexedSchemas, known: ReadonlySet<string>) {
  const seen = new Set<string>();
  for (const { prefix, relations } of rules) {
    assert.ok(known.has(prefix), `Unknown entity ${prefix}`);
    assert.equal(relations.endpoints, undefined, `Legacy endpoints in ${prefix}`);
    for (const { relation, to, labels } of relations.exact ?? []) {
      const id = JSON.stringify([prefix, relation, to]);
      assert.ok(known.has(to), `Unknown target in ${id}`);
      assert.ok(!seen.has(id), `Duplicate declaration for ${id}`);
      seen.add(id);
      for (const locale of ["en", "ru"] as const) {
        assert.equal(labels[locale].length, 2, `Missing ${locale} labels for ${id}`);
        assert.ok(
          labels[locale].every((label) => typeof label === "string" && label.trim()),
          `Empty ${locale} label for ${id}`,
        );
      }
    }
  }
}

function checkGroundingTriples(schema: EntitySchema, index: ReturnType<typeof workspaceRelationIndex>) {
  const rules = schema.grounding?.requiredRelations ?? [];
  for (const rule of rules) {
    for (const target of rule.targets) {
      const edges = rule.incoming ? index.inverse.get(schema.prefix) : index.outgoing.get(schema.prefix);
      assert.ok(
        edges?.some((edge) => edge.relation === rule.relation && (rule.incoming ? edge.from : edge.to) === target),
        `Missing grounding triple for ${schema.prefix} / ${rule.relation} / ${target}`,
      );
    }
  }
}

// Keep migrated pairs pinned so dropping the last target cannot reopen legacy writes.
function checkMigratedPairs(rules: typeof indexedSchemas, baseline: string) {
  const actual = new Map(
    rules.map(({ prefix, relations }) => [prefix, new Set(relations.exact?.map(({ relation }) => relation))]),
  );
  for (const line of baseline.trim().split("\n")) {
    const [source = "", ...relations] = line.split(" ");
    for (const relation of relations) {
      assert.ok(actual.get(source)?.has(relation), `Lost exact relation ${source} / ${relation}`);
    }
  }
}

void it("validates exact relations across the 77 registered entities", () => {
  assert.equal(ids.length, 77);
  assert.deepEqual(indexedSchemas.map(({ prefix }) => prefix).sort(), ids);
  checkTriples(indexedSchemas, new Set(ids));
  checkMigratedPairs(
    indexedSchemas,
    readFileSync(join(import.meta.dirname, "fixtures/exact-relation-pairs.txt"), "utf8"),
  );
  const index = workspaceRelationIndex(() => true);
  for (const schema of indexedSchemas) {
    if ("grounding" in schema) {
      checkGroundingTriples(schema as EntitySchema, index);
    }
  }
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (path) => !path.split(/[\\/]/).includes("node_modules") && /\.tsx?$/.test(path),
  )) {
    rejectEndpoints(file, readFileSync(join(root, file), "utf8"));
  }
});

void it("rejects legacy syntax, unknown entities, duplicate triples and incomplete labels", () => {
  assert.throws(() => {
    rejectEndpoints("fixture.ts", 'const rules = { ["endpoints"]: {} };');
  }, /Legacy endpoints/);
  const edge = {
    relation: "partOf",
    to: "product",
    labels: { en: ["Part of", "Contains"], ru: ["Часть", "Содержит"] },
  } as const;
  const known = new Set(["feature", "product"]);
  const validate = (exact: NonNullable<EntitySchema["relations"]["exact"]>) => {
    checkTriples([{ prefix: "feature", relations: { exact, out: ["partOf"], in: [] } }], known);
  };
  assert.doesNotThrow(() => {
    validate([edge]);
  });
  assert.throws(() => {
    validate([{ ...edge, to: "missing" }]);
  }, /Unknown target/);
  assert.throws(() => {
    validate([edge, { ...edge, labels: { ...edge.labels, ru: ["Входит", "Включает"] } }]);
  }, /Duplicate declaration/);
  assert.throws(() => {
    validate([{ ...edge, labels: { ...edge.labels, ru: ["Часть", ""] } }]);
  }, /Empty ru label/);
});

void it("rejects fallback to legacy after deleting the last exact triple", () => {
  const relations = { out: ["authoredBy"], in: [] };
  assert.throws(() => {
    checkMigratedPairs([{ prefix: "commit", relations }], "commit authoredBy");
  }, /Lost exact relation commit \/ authoredBy/);
});

void it("rejects a grounding rule whose target has no matching triple", () => {
  const missing = {
    ...hypothesis,
    grounding: {
      ...hypothesis.grounding,
      requiredRelations: [{ relation: "appliesTo", targets: ["account"], count: 1, requiredFor: ["active"] }],
    },
  } satisfies EntitySchema;
  assert.throws(() => {
    checkGroundingTriples(
      missing,
      workspaceRelationIndex(() => true),
    );
  }, /Missing grounding triple for hypothesis \/ appliesTo \/ account/);
});
