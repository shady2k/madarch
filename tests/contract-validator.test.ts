import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  cappedInteger,
  closedEmpty,
  nonEmptyString,
  optionalId,
  positiveInteger,
} from "../plugins/platform/contract-validator/src/generated.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { assertJsonData } from "../plugins/platform/contract-validator/src/json-data.ts";
import { assertClosedSchema } from "../plugins/platform/contract-validator/tools/schema-profile.ts";
import { renderGeneratedSource } from "../tools/contract-validator/build.ts";

function schemaIssue(schema: unknown): string {
  try {
    assertClosedSchema(schema);
    return "";
  } catch (error: unknown) {
    return error instanceof Error ? error.message : "non-error";
  }
}

describe("closed schema profile accepts", () => {
  test("accepts closed declarative schemas with nested objects and arrays", () => {
    assertClosedSchema({ type: "object", additionalProperties: false });
    assertClosedSchema({
      type: "object",
      additionalProperties: false,
      required: ["payload"],
      properties: {
        payload: {
          type: "object",
          additionalProperties: false,
          properties: { id: { type: "integer", minimum: 1 } },
        },
      },
    });
    assertClosedSchema({ type: "array", items: { type: "string", minLength: 1 }, minItems: 1 });
    assertClosedSchema({ type: "string", enum: ["open", "closed"] });
  });
});

describe("closed schema profile rejects", () => {
  test("rejects empty, boolean and open schemas", () => {
    for (const schema of [{}, true, false, [], null, undefined, "object", 42]) {
      expect(schemaIssue(schema)).not.toBe("");
    }
    expect(schemaIssue({ type: "object" })).toContain("additionalProperties");
    expect(schemaIssue({ type: "object", additionalProperties: true })).toContain("additionalProperties");
    expect(schemaIssue({ type: "object", additionalProperties: { type: "string" }, properties: {} })).toContain(
      "additionalProperties",
    );
    expect(schemaIssue({ type: "object", additionalProperties: false, properties: { nested: {} } })).not.toBe("");
  });

  test("rejects defaults, coercion hints and unsupported schema keywords", () => {
    const invalid: unknown[] = [
      { type: "string", default: "x" },
      { type: "integer", minimum: 1, default: 1 },
      { type: "string", format: "email" },
      { type: "string", $ref: "#/definitions/x" },
      { type: "string", anyOf: [{ type: "string" }] },
      { type: "object", additionalProperties: false, properties: { x: true } },
      { type: "object", additionalProperties: false, required: ["missing"] },
      { type: "array" },
      { type: "string", minLength: 2, maxLength: 1 },
      { type: "string", minLength: -1 },
      { type: "string", enum: [] },
    ];
    for (const schema of invalid) expect(schemaIssue(schema)).not.toBe("");
    expect(schemaIssue({ type: "string", default: "x" })).toContain(".default");
  });
});

describe("contract-validator generated source", () => {
  test("generated standalone validator is fresh and has no runtime codegen", async () => {
    const target = resolve(import.meta.dirname, "../plugins/platform/contract-validator/src/generated.ts");
    const generated = await readFile(target, "utf8");
    expect(await renderGeneratedSource()).toBe(generated);
    expect(generated).not.toMatch(/new Function|eval\(|Function\(/);
    expect(generated).not.toContain("require(");
    expect(generated).toContain('import ucs2length from "ajv/dist/runtime/ucs2length"');
  });
});

describe("compiled closed object validators", () => {
  test("closedEmpty rejects extra fields and reports them without stripping", () => {
    expect(closedEmpty({})).toBe(true);
    const input = { unexpected: 42 };
    expect(closedEmpty(input)).toBe(false);
    expect(closedEmpty.errors?.[0]).toMatchObject({
      instancePath: "",
      schemaPath: "#/additionalProperties",
      keyword: "additionalProperties",
      params: { additionalProperty: "unexpected" },
    });
    expect(input).toEqual({ unexpected: 42 });
  });

  test("optionalId validates closed objects and rejects unequal types without coercion", () => {
    expect(optionalId({})).toBe(true);
    expect(optionalId({ id: "ok" })).toBe(true);
    expect(optionalId({ id: 42 })).toBe(false);
    expect(optionalId.errors?.[0]?.keyword).toBe("type");
    expect(optionalId({ id: null })).toBe(false);
    expect(optionalId({ id: "ok", extra: true })).toBe(false);
    expect(optionalId.errors?.[0]?.keyword).toBe("additionalProperties");
  });
});

describe("compiled scalar validators", () => {
  test("nonEmptyString uses the Ajv runtime helper and positiveInteger does not coerce", () => {
    expect(nonEmptyString("x")).toBe(true);
    expect(nonEmptyString("")).toBe(false);
    expect(nonEmptyString.errors?.[0]).toMatchObject({ keyword: "minLength", params: { limit: 1 } });
    expect(nonEmptyString(1)).toBe(false);
    expect(positiveInteger(1)).toBe(true);
    for (const bad of [0, -1, 1.5, "1", null, true]) expect(positiveInteger(bad)).toBe(false);
    expect(positiveInteger(0)).toBe(false);
    expect(positiveInteger.errors?.[0]).toMatchObject({
      keyword: "minimum",
      params: { comparison: ">=", limit: 1 },
    });
    expect(cappedInteger(100)).toBe(true);
    expect(cappedInteger(101)).toBe(false);
    expect(cappedInteger.errors?.[0]).toMatchObject({
      keyword: "maximum",
      params: { comparison: "<=", limit: 100 },
    });
  });
});

describe("compiled validators and skeleton", () => {
  test("live values, functions and accessors are rejected before getters run", () => {
    let getterCalls = 0;
    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, "id", {
      enumerable: true,
      get(): string {
        getterCalls++;
        return "x";
      },
    });
    expect(optionalId(accessor)).toBe(false);
    expect(getterCalls).toBe(0);
    class Live {
      id = "x";
    }
    expect(optionalId(new Live())).toBe(false);
    expect(optionalId({ id: (): string => "x" })).toBe(false);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => {
      assertJsonData(cyclic);
    }).toThrow("cyclic");
  });

  test("skeleton plugin exposes its manifest without startup dependencies", () => {
    const plugin = createContractValidator();
    expect(plugin.manifest).toMatchObject({ id: "contract-validator", requires: [], provides: [] });
    expect(typeof plugin.setup).toBe("function");
  });
});
