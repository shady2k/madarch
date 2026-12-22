import { expect, test } from "bun:test";
import { compileSpec } from "../packages/operation-spec/src/index.ts";
import { translateOperations } from "../plugins/interface/web/src/translate-operations.ts";

const owner = { owner: "selection-plugin", prefix: "selection" };
const spec = {
  name: "selection.fetch",
  description: "Fetch rows",
  permission: "selection.read",
  inputSchema: { parse: (raw: unknown) => raw },
  handler: () => Promise.resolve([]),
  entityKind: "selection.collection",
  collection: {
    space: "Selection",
    label: "Rows",
    columns: [],
    locales: { en: { label: "Rows", space: "Selection" } },
  },
} as const;

test("object role survives descriptor serialization and localization", () => {
  const { descriptor } = compileSpec(owner, { ...spec, objectRole: "rows" });
  expect(JSON.stringify(descriptor)).toContain('"objectRole":"rows"');
  expect(translateOperations([descriptor])[0]?.objectRole).toBe("rows");
  expect(compileSpec(owner, spec).descriptor).not.toHaveProperty("objectRole");
});

test("roles require a workspace operation with the permitted mode", () => {
  expect(() => compileSpec(owner, { ...spec, objectRole: "rows", mode: "write" })).toThrow("Invalid object role");
  expect(() => compileSpec(owner, { ...spec, objectRole: "save-view" })).toThrow("Invalid object role");
  expect(() => compileSpec(owner, { ...spec, objectRole: "blocks", scope: "app" })).toThrow("Invalid object role");
  expect(compileSpec(owner, { ...spec, objectRole: "save-view", mode: "write" }).descriptor.objectRole).toBe(
    "save-view",
  );
});
