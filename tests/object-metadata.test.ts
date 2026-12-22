import { expect, test } from "bun:test";
import { resolveObjectBinding, resolveObjectRole } from "../packages/contracts/ui/src/index.ts";
import { loadSlots, type BrowserContribution } from "../plugins/interface/web/src/slots.ts";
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
  expect(
    resolveObjectBinding([list, schema, { ...detail, entityKind: "other.kind" }], spec.entityKind),
  ).toBeUndefined();
  expect(resolveObjectBinding([list, schema], spec.entityKind)).toBeUndefined();
  const competing = { ...list, name: "other.list", owner: "other", collection: spec.collection };
  expect(resolveObjectBinding([list, schema, detail, competing], spec.entityKind)).toBeUndefined();
});

test("structured renderer conflicts disable only that version until the duplicate is removed", () => {
  const contribution = (componentId: string, version: string): BrowserContribution => ({
    slot: "component",
    componentId,
    version: "1",
    url: "/fixture",
    framework: "react",
    renders: { format: "structured", version },
    render: () => null,
  });
  const [a, b, v2] = [contribution("a", "1"), contribution("b", "1"), contribution("c", "2")];
  const slots = loadSlots([a, b, v2]);
  expect(slots.dataRenderer("structured", "1")).toBeUndefined();
  expect(slots.dataRenderer("structured", "2")).toBe("c");
  slots.update([], [{ slot: "component", id: "b" }]);
  expect(slots.dataRenderer("structured", "1")).toBe("a");
  slots.update([b]);
  expect(slots.dataRenderer("structured", "1")).toBeUndefined();
});
