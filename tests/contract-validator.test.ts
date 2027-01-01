import { jsonValueDefinitions, jsonValueRef } from "../packages/plugin-api/src/index.ts";
import {
  makeApplySchema,
  readSchema,
} from "../plugins/data/graph-operations/src/graph-operations.operation-schemas.ts";
import { dispatchSchema } from "../plugins/platform/automation-operations/src/automation.operation-schemas.ts";
import assert from "node:assert/strict";
import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { parseQueryFilter } from "../packages/contracts/object/src/index.ts";
import { entityInputs } from "../packages/entity-runtime/src/entity-inputs.ts";
import { searchSchema } from "../packages/graph-query/src/graph-query.operation-schemas.ts";
import { schema as useCaseSchema } from "../plugins/entity/use-case/src/schema.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { schemaKey } from "../plugins/platform/contract-validator/src/schema-key.ts";
import { assertClosedSchema } from "../plugins/platform/contract-validator/tools/schema-profile.ts";
import { bundleSchemas, renderGeneratedSource } from "../tools/contract-validator/build.ts";

const compile = createContractValidator().compile;
const validatorDir = resolve(import.meta.dirname, "../plugins/platform/contract-validator");
const artifact = join(resolve(import.meta.dirname, ".."), "vendor/contract-validator/generated.mjs");
const closed = { type: "object", additionalProperties: false } as const;
const string = { type: "string" } as const;
const payloadSchema = {
  ...closed,
  required: ["name", "items"],
  properties: {
    name: { ...string, maxLength: 3, minLength: 1, pattern: "^[a-z]+$" },
    items: {
      type: "array",
      minItems: 1,
      maxItems: 2,
      items: { type: "number", multipleOf: 2, exclusiveMinimum: 0, exclusiveMaximum: 8 },
    },
    option: {
      anyOf: [
        { ...closed, properties: { text: { ...string, enum: ["on", "off"] } }, required: ["text"] },
        { ...closed, properties: { flag: { type: ["null", "boolean"] } }, required: ["flag"] },
        { type: "null" },
      ],
    },
  },
};

const valid = { name: "abc", items: [2] };
const fixtures: readonly [string, unknown, boolean][] = [
  ["valid", valid, true],
  ["required", { name: "abc" }, false],
  ["minLength", { ...valid, name: "" }, false],
  ["maxLength", { ...valid, name: "abcd" }, false],
  ["pattern", { ...valid, name: "a!" }, false],
  ["minItems", { ...valid, items: [] }, false],
  ["maxItems", { ...valid, items: [2, 4, 6] }, false],
  ["multipleOf", { ...valid, items: [3] }, false],
  ["exclusiveMinimum", { ...valid, items: [0] }, false],
  ["exclusiveMaximum", { ...valid, items: [8] }, false],
  ["no coercion", { ...valid, items: ["2"] }, false],
  ["outer unknown field", { ...valid, extra: true }, false],
  ["text branch", { ...valid, option: { text: "on" } }, true],
  ["enum", { ...valid, option: { text: "other" } }, false],
  ["boolean branch", { ...valid, option: { flag: false } }, true],
  ["nullable tuple", { ...valid, option: { flag: null } }, true],
  ["nullable anyOf", { ...valid, option: null }, true],
  ["mixed branches", { ...valid, option: { text: "on", flag: false } }, false],
  ["nested unknown field", { ...valid, option: { flag: false, extra: true } }, false],
];

test("standalone Ajv evaluates the closed profile without coercion or mutation", async () => {
  const bundled = await bundleSchemas([{ location: "test inputs", schema: payloadSchema }]);
  const url = `data:text/javascript;base64,${Buffer.from(bundled).toString("base64")}`;
  const { validators } = (await import(url)) as { validators: ReadonlyMap<string, (input: unknown) => boolean> };
  const validate = validators.get(schemaKey(payloadSchema));
  expect(validate).toBeDefined();
  for (const [label, input, matches] of fixtures) {
    const before = structuredClone(input);
    expect(validate?.(input), label).toBe(matches);
    expect(input).toEqual(before);
  }
});

describe("closed schema profile", () => {
  test.each(
    [
      {},
      true,
      false,
      [],
      null,
      undefined,
      "object",
      42,
      { type: "object" },
      { ...closed, additionalProperties: true },
      { ...closed, properties: { nested: {} } },
      { ...closed, required: ["missing"] },
      { ...string, default: "x" },
      { ...string, format: "email" },
      { ...string, $ref: "#/definitions/x" },
      { ...string, anyOf: [string] },
      { ...string, pattern: "[" },
      { type: ["string", "integer"] },
      { type: ["null", "null"] },
      { type: ["string", "integer", "null"] },
      { type: "array" },
      { type: "array", items: {} },
      { anyOf: [] },
      { anyOf: [string, { type: "object" }] },
      { anyOf: [string, { type: ["object", "null"], additionalProperties: true }] },
      { ...string, minLength: 2, maxLength: 1 },
      { ...string, minLength: -1 },
      { ...string, enum: [] },
    ].map((schema) => [schema] as const),
  )("rejects non-profile declaration %#", (schema) => {
    expect(() => {
      assertClosedSchema(schema);
    }).toThrow();
  });
});

test("compiled assertion rejects values outside JSON without leaking details or invoking getters", () => {
  let getterCalls = 0;
  const accessor = {
    get steps() {
      getterCalls++;
      return null;
    },
  };
  const assertInput = compile(entityInputs(useCaseSchema).update);
  const base = { id: "one", requestId: "one" };
  class Live {
    steps = null;
  }
  for (const patch of [accessor, new Live(), { steps: () => null }, { goal: undefined }, { steps: [{ id: "a" }] }]) {
    expect(() => {
      assertInput({ ...base, patch });
    }).toThrow(/^Invalid input:/);
  }
  expect(getterCalls).toBe(0);
  expect(() => {
    assertInput({ ...base, patch: { steps: null } });
  }).not.toThrow();
  expect(() => compile({ ...closed, properties: { unregistered: string } })).toThrow("*.operation-schemas.ts");
});

test("published list and search schemas resolve bounded local filter definitions", () => {
  const leaf = { op: "eq", field: "status", value: "active" };
  const nest = (depth: number): object => (depth === 0 ? leaf : { op: "and", items: [nest(depth - 1)] });
  for (const schema of [entityInputs(useCaseSchema).list, searchSchema]) {
    assertClosedSchema(schema);
    const assertInput = compile(schema);
    expect(() => {
      assertInput({ filter: nest(10) });
    }).not.toThrow();
    for (const filter of [nest(11), { op: "and", items: [{ ...leaf, value: { invalid: true } }] }]) {
      expect(() => {
        assertInput({ filter });
      }).toThrow(/^Invalid input:/);
    }
  }
});

test("schema keys sort object keys without erasing constraints, data or branch order", () => {
  const first = {
    ...closed,
    properties: { description: { ...string, description: "annotation" }, a: string },
    required: ["a", "description"],
  };
  const reordered = { required: first.required, properties: { a: string, description: string }, ...closed };
  expect(schemaKey(first)).toBe(schemaKey(reordered));
  expect(schemaKey(first)).not.toBe(schemaKey({ ...reordered, required: [...first.required].reverse() }));
  expect(schemaKey(first)).not.toBe(schemaKey({ ...closed, properties: { a: string } }));
  expect(schemaKey({ anyOf: [string, closed] })).not.toBe(schemaKey({ anyOf: [closed, string] }));
  expect(schemaKey({ ...closed, enum: [{ description: "a" }] })).not.toBe(
    schemaKey({ ...closed, enum: [{ description: "b" }] }),
  );
});

function forbiddenSyntax(code: string): readonly string[] {
  const ast = ts.createSourceFile("standalone.ts", code, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  function visit(node: ts.Node): void {
    if (ts.isIdentifier(node) && ["Function", "eval", "require"].includes(node.text)) problems.push(node.text);
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (spec.startsWith("ajv") || spec.includes("/tools/")) problems.push(spec);
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return problems;
}

test("tracked standalone bundle is reproducible and runtime contains no compiler or codegen", async () => {
  const generated = await readFile(artifact, "utf8");
  expect(await renderGeneratedSource()).toBe(generated);
  expect(forbiddenSyntax(generated)).toEqual([]);
  for (const file of new Bun.Glob("src/**/*.ts").scanSync({ cwd: validatorDir })) {
    expect(forbiddenSyntax(await readFile(join(validatorDir, file), "utf8")), file).toEqual([]);
  }
  const obsolete = ["transform.ts", "errors.ts", "control-flow.ts"];
  for (const file of obsolete)
    expect(await Bun.file(resolve(import.meta.dirname, "../tools/contract-validator", file)).exists()).toBe(false);
}, 20_000);

async function writeDeclaration(root: string, path: string, schema: object) {
  const file = join(root, path);
  await writeFile(file, `export const operationSchemas = [${JSON.stringify(schema)}];\n`);
}

test("two independent input files regenerate in path order and removal or unbuilt edits change the bundle", async () => {
  const root = await mkdtemp(join(tmpdir(), "madarch-validator-"));
  try {
    await mkdir(join(root, "packages"));
    await mkdir(join(root, "plugins"));
    const left = "packages/first.operation-schemas.ts";
    const right = "plugins/second.operation-schemas.ts";
    await writeDeclaration(root, left, string);
    const first = await renderGeneratedSource(root);
    await writeDeclaration(root, right, closed);
    const combined = await renderGeneratedSource(root);
    expect(combined).not.toBe(first);
    await rm(join(root, left));
    expect(await renderGeneratedSource(root)).not.toBe(combined);
    await writeDeclaration(root, left, string);
    expect(await renderGeneratedSource(root)).toBe(combined);
    await writeDeclaration(root, left, { ...string, minLength: 1 });
    expect(await renderGeneratedSource(root)).not.toBe(combined);
    await writeDeclaration(root, left, { ...string, pattern: "[" });
    await assert.rejects(renderGeneratedSource(root), {
      message: /first\.operation-schemas\.ts:operationSchemas\[0\]#\.pattern/,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const filterLeaf = {
  ...closed,
  properties: { op: { ...string, enum: ["is-empty"] }, field: string },
  required: ["op", "field"],
};
function filterAt(depth: number): object {
  const items =
    depth === 0 ? { type: "array", items: filterLeaf, maxItems: 0 } : { type: "array", items: filterAt(depth - 1) };
  const group = { ...closed, properties: { op: { ...string, enum: ["and", "or"] }, items }, required: ["op", "items"] };
  return { anyOf: [filterLeaf, group] };
}

test("closed recursive filter structure fits standalone with the saved-view depth budget", async () => {
  const schema = filterAt(8);
  const js = await bundleSchemas([{ location: "bounded filter fixture", schema }]);
  const module = `data:text/javascript;base64,${Buffer.from(js).toString("base64")}`;
  const { validators } = (await import(module)) as { validators: ReadonlyMap<string, (input: unknown) => boolean> };
  const validator = validators.get(schemaKey(schema));
  let input: unknown = { op: "is-empty", field: "status" };
  for (let i = 0; i < 8; i++) input = { op: "and", items: [input] };
  const oneTooDeep = { op: "and", items: [input] };
  expect(parseQueryFilter(input)).toBeDefined();
  expect(validator?.(input)).toBe(true);
  expect(parseQueryFilter(oneTooDeep)).toBeUndefined();
  expect(validator?.(oneTooDeep)).toBe(false);
  expect(validator?.({ op: "and", items: [input], field: "status" })).toBe(false);
});

function nestedArrays(depth: number): unknown {
  return Array.from({ length: depth }).reduce<unknown>((value) => [value], "leaf");
}

test("standalone declarations share JSON levels without changing local reference scope", async () => {
  const definitions = jsonValueDefinitions();
  const schema = (key: string) => ({ ...closed, required: [key], properties: { [key]: jsonValueRef() }, definitions });
  const declarations = ["one", "two"].map((key) => ({ location: key, schema: schema(key) }));
  const one = await bundleSchemas(declarations.slice(0, 1));
  const two = await bundleSchemas(declarations);
  const functions = (source: string) => [...source.matchAll(/function validate\d+\(/g)].length;
  expect(functions(two) - functions(one)).toBe(1);
  const localRef = { $ref: "#/definitions/value" };
  const local = (type: "string" | "number") => ({
    ...closed,
    properties: { value: localRef },
    definitions: { value: { type } },
  });
  const localBundle = await bundleSchemas(
    ["string", "number"].map((type) => ({
      location: type,
      schema: local(type as "string" | "number"),
    })),
  );
  const url = `data:text/javascript;base64,${Buffer.from(localBundle).toString("base64")}`;
  const { validators } = (await import(url)) as { validators: ReadonlyMap<string, (input: unknown) => boolean> };
  expect(validators.get(schemaKey(local("string")))?.({ value: 3 })).toBe(false);
  expect(validators.get(schemaKey(local("number")))?.({ value: 3 })).toBe(true);
});

test("standalone declarations enforce the operation-root JSON budget", async () => {
  const graph = makeApplySchema();
  const schemas = [graph, dispatchSchema];
  const source = await bundleSchemas(schemas.map((schema, index) => ({ location: String(index), schema })));
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  const { validators } = (await import(url)) as { validators: ReadonlyMap<string, (input: unknown) => boolean> };
  const graphInput = (depth: number) => ({
    requestId: "r",
    changes: [{ kind: "support", value: { id: "n", validFrom: "2026-01-01T00:00:00Z", fact: nestedArrays(depth) } }],
  });
  const dispatchInput = (depth: number) => ({ id: "r", revision: "1", input: nestedArrays(depth) });
  for (const [schema, input, max] of [
    [graph, graphInput, 60],
    [dispatchSchema, dispatchInput, 63],
  ] as const) {
    const validate = validators.get(schemaKey(schema));
    expect(validate?.(input(max))).toBe(true);
    expect(validate?.(input(max + 1))).toBe(false);
  }
});

test("compiled contract validator accepts graph.read idPrefix and rejects invalid inputs", () => {
  const assertInput = compile(readSchema);
  expect(() => {
    assertInput({ idPrefix: "fill-handoff:run-1:prod:", limit: 200 });
  }).not.toThrow();
  expect(() => {
    assertInput({ idPrefix: "fill-handoff:run-1:prod:", cursor: "abc", limit: 200 });
  }).not.toThrow();
  for (const bad of [{ idPrefix: "" }, { idPrefix: 123 }, { idPrefix: "ok", extra: true }]) {
    expect(() => {
      assertInput(bad);
    }).toThrow(/^Invalid input:/);
  }
});
