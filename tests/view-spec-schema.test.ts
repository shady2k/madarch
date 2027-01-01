import { expect, test } from "bun:test";
import {
  parseViewSpec,
  viewSpecDefinitions,
  viewSpecSchema,
  type JsonValue,
} from "../packages/contracts/object/src/index.ts";
import { schemaKey } from "../plugins/platform/contract-validator/src/schema-key.ts";
import { assertClosedSchema } from "../plugins/platform/contract-validator/tools/schema-profile.ts";
import { bundleSchemas } from "../tools/contract-validator/build.ts";

const closed = { type: "object", additionalProperties: false } as const;
const string = { type: "string" };
const ref = (name: string) => ({ $ref: `#/definitions/${name}` });
const pattern = String.raw`^(?!(?:__proto__|constructor|prototype)(?![\s\S]))[\s\S]*$`;
const dict = { ...closed, patternProperties: { [pattern]: string } };
const nested = (schema: object) => ({ ...closed, properties: { settings: schema } });

const rejected = {
  "root dictionary": dict,
  "root union dictionary": { anyOf: [string, { anyOf: [dict] }] },
  "root dictionary through cached child ref": {
    anyOf: [nested(ref("dict")), ref("alias")],
    definitions: { dict, alias: ref("dict") },
  },
  "open dictionary": nested({ ...dict, additionalProperties: true }),
  "schema additionalProperties": nested({ ...dict, additionalProperties: string }),
  "nullable dictionary": nested({ ...dict, type: ["object", "null"] }),
  "dictionary with properties": nested({ ...dict, properties: {} }),
  "dictionary with required": nested({ ...dict, required: [] }),
  "empty pattern map": nested({ ...dict, patternProperties: {} }),
  "arbitrary pattern": nested({ ...dict, patternProperties: { ".*": string } }),
  "multiple patterns": nested({ ...dict, patternProperties: { ...dict.patternProperties, ".*": string } }),
  "empty dictionary value schema": nested({ ...dict, patternProperties: { [pattern]: {} } }),
  "boolean dictionary value schema": nested({ ...dict, patternProperties: { [pattern]: true } }),
  "missing ref": nested(ref("missing")),
  "external ref": nested({ $ref: "other.json#/definitions/value" }),
  "non-simple ref": { ...nested(ref("value\n")), definitions: { value: string } },
  "escaped ref": { ...nested(ref("%76alue")), definitions: { value: string } },
  "ref with siblings": { ...nested({ ...ref("value"), description: "annotation" }), definitions: { value: string } },
  "root ref with siblings": { ...ref("value"), definitions: { value: string } },
  $id: { ...closed, definitions: { value: { ...string, $id: "value" } } },
  "nested definitions": nested({ ...closed, definitions: { value: string } }),
  "non-map definitions": { ...closed, definitions: [] },
  "invalid unused definition": { ...closed, definitions: { value: {} } },
  "unused missing ref": { ...closed, definitions: { value: ref("missing") } },
  "self reference": { ...closed, definitions: { value: ref("value") } },
  "nested cycle": { ...closed, definitions: { a: nested(ref("b")), b: ref("a") } },
};

test.each(Object.entries(rejected))("rejects %s", (_label, schema) => {
  expect(() => {
    assertClosedSchema(schema);
  }).toThrow();
});

test("canonicalizes definition and dictionary value schemas, not their names or ref targets", () => {
  const sample = { ...nested(ref("description")), definitions: { description: dict, other: string } };
  const annotated = {
    ...sample,
    definitions: {
      other: string,
      description: { ...dict, patternProperties: { [pattern]: { ...string, description: "value" } } },
    },
  };
  expect(schemaKey(annotated)).toBe(schemaKey(sample));
  expect(schemaKey({ ...sample, ...nested(ref("other")) })).not.toBe(schemaKey(sample));
  expect(JSON.parse(schemaKey(sample))).toEqual(sample);
});

const wrappers = [
  { ...closed, required: ["source", "settings"], properties: { source: string, settings: viewSpecSchema } },
  { ...closed, required: ["id"], properties: { id: string, settings: viewSpecSchema } },
  { ...closed, required: ["id"], properties: { id: string, contextRef: string, settings: viewSpecSchema } },
].map((schema) => ({ ...schema, definitions: viewSpecDefinitions }));

async function compileViews() {
  const schemas = wrappers.map((schema, i) => ({ schema, location: `view declaration ${String(i)}` }));
  const js = await bundleSchemas(schemas);
  const url = `data:text/javascript;base64,${Buffer.from(js).toString("base64")}`;
  const { validators } = (await import(url)) as { validators: ReadonlyMap<string, (input: JsonValue) => boolean> };
  return { js, validators };
}

function wrap(value: JsonValue, depth: number, next: (node: JsonValue) => JsonValue): JsonValue {
  for (let i = 0; i < depth; i++) value = next(value);
  return value;
}

const group = (node: JsonValue) => ({ op: "and", items: [node] });
const leaf = { op: "eq", field: "status" } as const;
const settingsFor = (value: JsonValue) => ({ filter: { ...leaf, value } });
const jsonAt = (value: JsonValue, depth: number) => wrap(value, depth, (node) => [{ next: node }]);
const fixtures: readonly (readonly [JsonValue, boolean])[] = [
  [{ filter: leaf }, true],
  [settingsFor(null), true],
  [{ filter: wrap(leaf, 8, group) }, true],
  [{ filter: wrap({ op: "or", items: [] }, 8, group) }, true],
  [{ filter: wrap(leaf, 9, group) }, false],
  ...[null, false, "text", 1.25, [], {}].map((value) => [settingsFor(jsonAt(value, 8)), true] as const),
  [settingsFor(jsonAt([null], 8)), false],
  [settingsFor(jsonAt({ next: null }, 8)), false],
  [settingsFor({ "": null, "line\nbreak": [{ "constructor\n": true, "__proto__\r": false }] }), true],
  ...["__proto__", "constructor", "prototype"].map((key) => [settingsFor([{ deeper: { [key]: 42 } }]), false] as const),
  [{ display: "table", extra: true }, false],
  [{ sort: { field: "status", direction: "asc", extra: true } }, false],
  [{ filter: { ...leaf, extra: true } }, false],
  [{ filter: { ...group(leaf), extra: true } }, false],
];

test("three standalone view declarations stay bounded", async () => {
  const { js, validators } = await compileViews();
  expect(validators.size).toBe(3);
  expect(Buffer.byteLength(JSON.stringify(wrappers))).toBeLessThan(30_000);
  expect(Buffer.byteLength(js)).toBeLessThan(650_000);
});

test("standalone preserves exact view, filter and JSON depth and key constraints", async () => {
  const { validators } = await compileViews();
  for (const [i, wrapper] of wrappers.entries()) {
    const validate = validators.get(schemaKey(wrapper));
    expect(validate).toBeDefined();
    const base = i === 0 ? { source: "query" } : { id: "query" };
    for (const [settings, valid] of fixtures) expect(validate?.({ ...base, settings })).toBe(valid);
  }
  const absent = parseViewSpec({ filter: leaf });
  const explicit = parseViewSpec(settingsFor(null));
  expect(absent?.filter).toEqual(leaf);
  expect(explicit?.filter).toEqual({ ...leaf, value: null });
});
