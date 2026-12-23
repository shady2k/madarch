import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOperationSchemaPolicy } from "../gates/operation-schema-policy.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { updateNavigationSchema } from "../plugins/platform/workspace/src/workspace.operation-schemas.ts";

function scanFiles(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "madarch-schema-policy-"));
  try {
    for (const [fileName, source] of Object.entries(files)) {
      const fullPath = join(root, fileName);
      mkdirSync(join(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, source);
    }
    return checkOperationSchemaPolicy(root).map(({ rule }) => rule);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function scan(source: string, fileName = "plugins/demo/src/index.ts") {
  return scanFiles({ [fileName]: source });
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

test("checks local and imported schema references passed to inputSchema", () => {
  expect(
    scan(`const bad = { parse: (x: unknown) => x };
export const op = { name: "demo.bad", inputSchema: bad };`),
  ).toEqual(["operation-schema/legacy-parse"]);
  expect(
    scan(`const open = { type: "object", additionalProperties: true } as const;
export const op = { name: "demo.open", inputSchema: open };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const empty = {} as const;
export const op = { name: "demo.empty", inputSchema: empty };`),
  ).toEqual(["operation-schema/empty-schema"]);
  expect(
    scan(`const good = { type: "object", additionalProperties: false, properties: { id: { type: "string" } } } as const;
export const op = { name: "demo.good", inputSchema: good };`),
  ).toEqual([]);
  expect(
    scanFiles({
      "plugins/demo/src/helper.ts": "export const remoteBad = { parse: (x: unknown) => x };",
      "plugins/demo/src/index.ts": `import { remoteBad } from "./helper.ts";
export const op = { name: "demo.remote", inputSchema: remoteBad };`,
    }),
  ).toEqual(["operation-schema/legacy-parse"]);
});

test("distinguishes schema nodes from properties maps", () => {
  const emptyProps = `{ type: "object", additionalProperties: false, properties: {} } as const`;
  const parseField = `{ type: "object", additionalProperties: false, properties: { parse: { type: "string" } } } as const`;
  expect(scan(`export const op = { inputSchema: ${emptyProps} };`)).toEqual([]);
  expect(scan(`export const op = { inputSchema: ${parseField} };`)).toEqual([]);
  expect(scan(`export const s = ${emptyProps};`, "plugins/demo/src/demo.operation-schemas.ts")).toEqual([]);
  expect(scan(`export const s = ${parseField};`, "plugins/demo/src/demo.operation-schemas.ts")).toEqual([]);
  expect(
    scan(
      `export const s = { type: "object", additionalProperties: false, properties: { parse: { type: "object", additionalProperties: true } } } as const;`,
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(
      `export const op = { inputSchema: { type: "object", additionalProperties: false, enum: [{}, { parse: 1 }] } };`,
    ),
  ).toEqual([]);
});

test("updateNavigationSchema accepts internal newlines matching trim() contract", () => {
  const validate = createContractValidator().compile(updateNavigationSchema);
  expect(() => {
    validate({
      pages: ["a\nb"],
      views: [{ operation: "task.list", view: "board\nv2" }],
    });
  }).not.toThrow();
  expect(() => {
    validate({ pages: [" a"], views: [] });
  }).toThrow("Invalid input");
  expect(() => {
    validate({ pages: ["a "], views: [] });
  }).toThrow("Invalid input");
  expect(() => {
    validate({ pages: [""], views: [] });
  }).toThrow("Invalid input");
  expect(() => {
    validate({ pages: ["a"], views: [], extra: true });
  }).toThrow("Invalid input");
});
