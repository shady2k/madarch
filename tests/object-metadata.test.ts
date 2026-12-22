import { expect, test } from "bun:test";
import { resolveObjectBinding, resolveObjectRole } from "../packages/contracts/ui/src/index.ts";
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

test("ambiguous roles and foreign schema owners do not resolve", () => {
  const { descriptor } = compileSpec(owner, { ...spec, objectRole: "rows" });
  expect(resolveObjectRole([descriptor], "rows", spec.entityKind)).toBe(descriptor);
  expect(
    resolveObjectRole([descriptor, { ...descriptor, name: "other.rows" }], "rows", spec.entityKind),
  ).toBeUndefined();
  const list = {
    ...descriptor,
    collection: {
      ...spec.collection,
      schemaOperation: "selection.schema",
      detail: { operation: "selection.get", idField: "id", inputField: "id" },
    },
  };
  const schema = { name: "selection.schema", owner: owner.owner, description: "Schema" };
  const detail = { name: "selection.get", owner: owner.owner, description: "Detail" };
  expect(resolveObjectBinding([list, schema, detail], spec.entityKind)?.detail.operation).toBe(detail.name);
  expect(resolveObjectBinding([list, { ...schema, owner: "foreign" }, detail], spec.entityKind)).toBeUndefined();
  expect(resolveObjectBinding([list, schema, detail], "other.kind")).toBeUndefined();
});
