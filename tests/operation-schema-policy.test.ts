import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOperationSchemaPolicy } from "../gates/operation-schema-policy.ts";

function scan(source: string, fileName = "plugins/demo/src/index.ts") {
  const root = mkdtempSync(join(tmpdir(), "madarch-schema-policy-"));
  try {
    const fullPath = join(root, fileName);
    mkdirSync(join(fullPath, ".."), { recursive: true });
    writeFileSync(fullPath, source);
    return checkOperationSchemaPolicy(root).map(({ rule }) => rule);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("accepts strict closed declarative inputSchema", () => {
  const valid = `export const op = {
    name: "demo.run",
    inputSchema: { type: "object", additionalProperties: false, properties: { id: { type: "string" } } } as const,
  };`;
  expect(scan(valid)).toEqual([]);
});

test("rejects legacy parse validator in inputSchema", () => {
  expect(scan("export const op = { inputSchema: { parse: (x: unknown) => x } };")).toEqual([
    "operation-schema/legacy-parse",
  ]);
  expect(scan("export const op = { inputSchema: { parse(x: unknown) { return x; } } };")).toEqual([
    "operation-schema/legacy-parse",
  ]);
});

test("rejects empty object, any, and additionalProperties: true in inputSchema", () => {
  expect(scan("export const op = { inputSchema: {} };")).toEqual(["operation-schema/empty-schema"]);
  expect(scan("export const op = { inputSchema: {} as any };")).toEqual([
    "operation-schema/any-schema",
    "operation-schema/empty-schema",
  ]);
  expect(scan("export const op = { inputSchema: { type: 'object', additionalProperties: true } };")).toEqual([
    "operation-schema/open-schema",
  ]);
  expect(
    scan(
      "export const schema = { type: 'object', additionalProperties: true } as const;",
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual(["operation-schema/open-schema"]);
});
