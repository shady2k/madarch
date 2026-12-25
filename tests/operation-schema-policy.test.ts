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

test("resolves re-exports and ignores shadowed outer variables", () => {
  expect(
    scanFiles({
      "plugins/demo/src/schema.ts": "export const bad = { parse: (x: unknown) => x };",
      "plugins/demo/src/reexport/index.ts": 'export { bad } from "../schema.ts";',
      "plugins/demo/src/index.ts": `import { bad } from "./reexport";
export const op = { name: "demo.reexport", inputSchema: bad };`,
    }),
  ).toEqual(["operation-schema/legacy-parse"]);
  expect(
    scanFiles({
      "plugins/demo/src/schema.ts": "export const open = { type: 'object', additionalProperties: true } as const;",
      "plugins/demo/src/barrel/index.ts": 'export * from "../schema.ts";',
      "plugins/demo/src/index.ts": `import { open as renamed } from "./barrel";
export const op = { name: "demo.barrel", inputSchema: renamed };`,
    }),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const s = { parse: (x: unknown) => x };
export function make(s: Record<string, unknown>) {
  return { name: "demo.shadowed", inputSchema: s };
}`),
  ).toEqual([]);
  expect(
    scan(`const inputSchema = { parse: (x: unknown) => x };
export function make(inputSchema: Record<string, unknown>) {
  return { name: "demo.shadowedShorthand", inputSchema };
}`),
  ).toEqual([]);
});

test("checks shorthand inputSchema property", () => {
  expect(
    scan(`const inputSchema = {};
export const op = { name: "demo.emptyShorthand", inputSchema };`),
  ).toEqual(["operation-schema/empty-schema"]);
  expect(
    scan(`const inputSchema = { type: "object", additionalProperties: true } as const;
export const op = { name: "demo.openShorthand", inputSchema };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scanFiles({
      "plugins/demo/src/schema.ts": "export const open = { type: 'object', additionalProperties: true } as const;",
      "plugins/demo/src/barrel/index.ts": 'export { open } from "../schema.ts";',
      "plugins/demo/src/index.ts": `import { open as inputSchema } from "./barrel";
export const op = { name: "demo.reexportShorthand", inputSchema };`,
    }),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const inputSchema = { type: "object", additionalProperties: false, properties: { id: { type: "string" } } } as const;
export const op = { name: "demo.goodShorthand", inputSchema };`),
  ).toEqual([]);
});

test("distinguishes schema nodes from inline and extracted properties maps", () => {
  const emptyProps = `{ type: "object", additionalProperties: false, properties: {} } as const`;
  const parseField = `{ type: "object", additionalProperties: false, properties: { parse: { type: "string" } } } as const`;
  expect(scan(`export const op = { inputSchema: ${emptyProps} };`)).toEqual([]);
  expect(scan(`export const op = { inputSchema: ${parseField} };`)).toEqual([]);
  expect(scan(`export const s = ${emptyProps};`, "plugins/demo/src/demo.operation-schemas.ts")).toEqual([]);
  expect(scan(`export const s = ${parseField};`, "plugins/demo/src/demo.operation-schemas.ts")).toEqual([]);
  expect(
    scan(
      `const properties = {};
export const s = { type: "object", additionalProperties: false, properties } as const;`,
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual([]);
  expect(
    scan(
      `const properties = { parse: { type: "string" } } as const;
export const s = { type: "object", additionalProperties: false, properties: properties } as const;`,
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual([]);
  expect(
    scan(
      `const properties = { bad: { type: "object", additionalProperties: true } } as const;
export const s = { type: "object", additionalProperties: false, properties } as const;`,
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual(["operation-schema/open-schema"]);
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

test("checks extracted property maps attached via spread", () => {
  expect(
    scan(
      `const sourceWithPath = { type: "object", additionalProperties: false, properties: { path: { type: "string" } } } as const;
const runCommon = { bad: { type: "object", additionalProperties: true } } as const;
export const runSchema = {
  type: "object",
  additionalProperties: false,
  properties: { source: sourceWithPath, ...runCommon },
} as const;`,
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(
      `const runCommon = { parse: { type: "string" } } as const;
export const runSchema = {
  type: "object",
  additionalProperties: false,
  properties: { id: { type: "string" }, ...runCommon },
} as const;`,
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual([]);
  expect(
    scan(
      `const base = { bad: { type: "object", additionalProperties: true } } as const;
const extended = { ...base } as const;
export const op = {
  inputSchema: { type: "object", additionalProperties: false, properties: { ...extended } },
};`,
    ),
  ).toEqual(["operation-schema/open-schema"]);
});

test("checks extracted branch arrays referenced by anyOf outside operation-schemas files", () => {
  expect(
    scan(`const branches = [{ type: "object", additionalProperties: true }] as const;
export const op = { name: "demo.anyOfRef", inputSchema: { anyOf: branches } };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const anyOf = [{ type: "object", additionalProperties: true }] as const;
export const op = { name: "demo.anyOfShorthand", inputSchema: { anyOf } };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const branches = [{ type: "object", additionalProperties: true }] as const;
export const op = { name: "demo.anyOfSpread", inputSchema: { anyOf: [...branches] } };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const branches = [{ type: "object", additionalProperties: false, properties: { id: { type: "string" } } }] as const;
export const op = { name: "demo.anyOfValid", inputSchema: { anyOf: branches } };`),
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

test("enforces object closedness across missing, constant, and spread additionalProperties", () => {
  expect(
    scan(
      `export const op = { inputSchema: { type: "object", additionalProperties: false, properties: { nested: { type: "object", properties: { a: { type: "string" } } } } } };`,
    ),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const ALLOW = true;
export const op = { inputSchema: { type: "object", additionalProperties: ALLOW } };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const CLOSED = false;
export const op = { inputSchema: { type: "object", additionalProperties: CLOSED } };`),
  ).toEqual([]);
  expect(
    scan(`const openBase = { type: "object", additionalProperties: true } as const;
export const op = { inputSchema: { ...openBase, properties: { a: { type: "string" } } } };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const openBase = { type: "object", additionalProperties: true } as const;
export const op = { inputSchema: { ...openBase, additionalProperties: false, properties: { a: { type: "string" } } } };`),
  ).toEqual([]);
  expect(scan(`export const op = { inputSchema: { type: ["object", "null"] } };`)).toEqual([
    "operation-schema/open-schema",
  ]);
});

test("checks schema tables via indexed access and Object.values without misclassifying enum constants", () => {
  expect(
    scanFiles({
      "plugins/demo/src/demo.operation-schemas.ts": `export const placementInputs = {
  ok: { type: "object", additionalProperties: false },
  bad: { type: "object", additionalProperties: false, properties: { x: { type: "object", additionalProperties: true } } },
} as const;
export const operationSchemas = Object.values(placementInputs);`,
    }),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scanFiles({
      "plugins/demo/src/tables.ts": `export const placementInputs = {
  ok: { type: "object", additionalProperties: false },
  bad: { type: "object", additionalProperties: false, properties: { x: { type: "object" } } },
} as const;`,
      "plugins/demo/src/index.ts": `import { placementInputs } from "./tables.ts";
export function op(action: "ok" | "bad") {
  return { name: "demo.table", inputSchema: placementInputs[action] };
}`,
    }),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(
      `const enumValues = [{}] as const;
export const s = { type: "object", additionalProperties: false, enum: enumValues } as const;`,
      "plugins/demo/src/demo.operation-schemas.ts",
    ),
  ).toEqual([]);
});

test("checks resolved any types and computed literal inputSchema property names", () => {
  expect(
    scan(`type Unchecked = any;
const schema: Unchecked = { type: "string" };
export const op = { name: "demo.anyAlias", inputSchema: schema };`),
  ).toEqual(["operation-schema/any-schema"]);
  expect(
    scan(`type Unchecked = any;
export interface Op { inputSchema: Unchecked; }`),
  ).toEqual(["operation-schema/any-schema"]);
  expect(scan(`export const op = { ["inputSchema"]: { parse: (x: unknown) => x } };`)).toEqual([
    "operation-schema/legacy-parse",
  ]);
});

test("expands spread closed() calls", () => {
  const runtime =
    "export const closed = (properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, properties });";
  expect(
    scanFiles({
      "plugins/demo/src/runtime.ts": runtime,
      "plugins/demo/src/index.ts": `import { closed } from "./runtime.ts";
export const op = { inputSchema: { ...closed({ settings: { type: "object" } }), definitions: {} } };`,
    }),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scanFiles({
      "plugins/demo/src/runtime.ts": runtime,
      "plugins/demo/src/index.ts": `import { closed } from "./runtime.ts";
export const op = { inputSchema: { ...closed({ settings: { type: "object", additionalProperties: false } }), definitions: {} } };`,
    }),
  ).toEqual([]);
  expect(
    scanFiles({
      "plugins/demo/src/runtime.ts": runtime,
      "plugins/demo/src/index.ts": `import { closed } from "./runtime.ts";
export const op = { inputSchema: { ...closed({ id: { type: "string" } }), additionalProperties: true } };`,
    }),
  ).toEqual(["operation-schema/open-schema"]);
});

test("follows JS object spread assignment order and checks emptiness after spread", () => {
  expect(
    scan(`const base = { type: "object", additionalProperties: true } as const;
export const op = { inputSchema: { ...base, additionalProperties: false, ...base } };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const defaults = { field: { type: "object", additionalProperties: true } } as const;
export const op = { inputSchema: { type: "object", additionalProperties: false, properties: { ...defaults, field: { type: "string" } } } };`),
  ).toEqual([]);
  expect(
    scan(`const empty = {} as const;
export const op = { inputSchema: { ...empty } };`),
  ).toEqual(["operation-schema/empty-schema"]);
});

test("checks conditional and property-access schemas while ignoring MCP tool descriptors", () => {
  expect(
    scan(`const bad = { type: "object", additionalProperties: true } as const;
const good = { type: "object", additionalProperties: false } as const;
export function op(flag: boolean) {
  return { name: "demo.cond", inputSchema: flag ? bad : good };
}`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const table = {
  ok: { type: "object", additionalProperties: false },
  update: { type: "object", properties: { name: { type: "string" } } },
} as const;
export const op = { name: "demo.prop", inputSchema: table.update };`),
  ).toEqual(["operation-schema/open-schema"]);
  expect(
    scan(`const table = {
  ok: { type: "object", additionalProperties: false },
  update: { type: "object", properties: { name: { type: "string" } } },
} as const;
export const op = { name: "demo.prop", inputSchema: table.ok };`),
  ).toEqual([]);
  expect(
    scanFiles({
      "plugins/interface/mcp/src/tools.ts": `import { fromJsonSchema } from "@modelcontextprotocol/server";
const generic = { type: "object" as const, additionalProperties: true };
export function listTools() {
  return { tools: [{ name: "graph.search", description: "graph.search", inputSchema: generic }] };
}
export { fromJsonSchema };`,
    }),
  ).toEqual([]);
});

test("rejects any-typed nested schemas passed inside properties", () => {
  expect(
    scan(`const child: any = { type: "string" };
export const op = {
  inputSchema: { type: "object", additionalProperties: false, properties: { child } },
};`),
  ).toEqual(["operation-schema/any-schema"]);
});
