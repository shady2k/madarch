import { expect, test } from "bun:test";
import {
  blockRefSchema,
  collectionRecordSchema,
  objectRefSchema,
  queryRecordSchema,
  rowsInputSchema,
  rowsResultSchema,
  savedViewRecordSchema,
  validateView,
  viewSpecSchema,
} from "../packages/contracts/object/src/index.ts";
import { selectLayout, validateLayout } from "../packages/contracts/ui/src/index.ts";

const ref = { entityKind: "work.task", id: "t1" };
const rules = { title: { type: "text", format: "plain" } };
const layout = {
  version: "1.0.0",
  root: {
    kind: "group",
    instanceId: "root",
    axis: "column",
    children: ["title", "properties", "body", "relations"].map((region) => ({
      kind: "region",
      instanceId: region,
      region,
    })),
  },
};
const view = { version: "1.0.0", sort: [], columns: ["title"], density: "normal", renderer: "table" } as const;

test("object references are data-only and closed", () => {
  expect(objectRefSchema.parse(ref)).toEqual(ref);
  expect(() => objectRefSchema.parse({ ...ref, operation: "task.get" })).toThrow();
  expect(() => objectRefSchema.parse({ ...ref, ["__proto__"]: {} })).toThrow();
});

test("an object layout has exactly four unique regions and no operation bindings", () => {
  expect(validateLayout(layout, { fieldRules: rules }, new Map()).ok).toBe(true);
  const children = layout.root.children;
  const invalid = (nodes: unknown[]) => ({ ...layout, root: { ...layout.root, children: nodes } });
  for (const raw of [
    invalid([]),
    invalid(children.slice(1)),
    invalid([...children, children[0]]),
    invalid([...children, { kind: "field", instanceId: "foreign", field: "private", format: "plain" }]),
    invalid([...children, { kind: "extension", instanceId: "ext", extensionId: "missing" }]),
    {
      ...layout,
      root: { ...layout.root, binding: { operation: "task.get" } },
    },
  ])
    expect(validateLayout(raw, { fieldRules: rules }, new Map()).ok).toBe(false);
});

test("view settings do not accept executable data or duplicate columns", () => {
  expect(viewSpecSchema.parse(view)).toEqual(view);
  expect(() => viewSpecSchema.parse({ ...view, columns: ["title", "title"] })).toThrow();
  expect(() => viewSpecSchema.parse({ ...view, where: { op: "and", args: [] } })).toThrow();
  expect(() => viewSpecSchema.parse({ ...view, where: { op: "sql", value: "SELECT 1" } })).toThrow();
});

const base = { id: "selection-1", key: "stable", title: "Inbox", version: 1 };
test("collection, query, saved view and block examples keep references separate from settings", () => {
  const query = { ...base, sourceKind: ref.entityKind };
  const saved = { ...base, order: 0, settings: view };
  expect(collectionRecordSchema.parse(base)).toEqual(base);
  expect(queryRecordSchema.parse(query)).toEqual(query);
  expect(savedViewRecordSchema.parse(saved)).toEqual(saved);
  expect(blockRefSchema.parse({ source: ref })).toEqual({ source: ref });
  const embed = { source: ref, view: { entityKind: "saved-view", id: saved.id } };
  expect(blockRefSchema.parse(embed)).toEqual(embed);
  expect(rowsInputSchema.parse({ ...embed, offset: 0, limit: 500 })).toMatchObject(embed);
  for (const limit of [0, 501]) expect(() => rowsInputSchema.parse({ source: ref, offset: 0, limit })).toThrow();
  expect(() => savedViewRecordSchema.parse({ ...saved, rows: [] })).toThrow();
});

test("views refuse hidden columns, unsupported predicates and non-permitted relations", () => {
  const policy = {
    fields: { title: { operators: ["eq"] as const, value: (value: unknown) => typeof value === "string" } },
    related: () => false,
    parent: () => false,
  };
  expect(validateView(view, policy)).toEqual(view);
  for (const input of [
    { ...view, columns: ["hidden"] },
    { ...view, sort: [{ field: "title", direction: "asc" }] },
    { ...view, where: { op: "eq", field: "title", value: 2 } },
    { ...view, where: { op: "related", relation: "member", direction: "out", target: ref } },
  ])
    expect(validateView(input, policy)).toBeUndefined();
});

test("legacy, incompatible, cyclic and deeply nested layouts select the base", () => {
  const args = [{ fieldRules: rules }, new Map<string, true>()] as const;
  expect(selectLayout(undefined, ...args)).toBeUndefined();
  expect(selectLayout({ ...layout, version: "2.0.0" }, ...args)).toBeUndefined();
  const cycle = { ...layout.root, children: [] as unknown[] };
  cycle.children.push(cycle);
  expect(selectLayout({ ...layout, root: cycle }, ...args)).toBeUndefined();
  let root: unknown = layout.root;
  for (let i = 0; i < 16; i++) root = { ...layout.root, instanceId: `group-${String(i)}`, children: [root] };
  expect(selectLayout({ ...layout, root }, ...args)).toBeUndefined();
  expect(selectLayout(layout, ...args)?.root).toMatchObject(layout.root);
});

test("rows response validates effective columns and cell values against authorized rules", () => {
  const schema = rowsResultSchema({
    fields: { title: { operators: [], value: () => false, cell: (v) => typeof v === "string" } },
    related: () => false,
    parent: () => false,
  });
  const response = { items: [{ ref, cells: { title: "Visible" } }], total: 1, revision: "r1", effective: view };
  expect(schema.safeParse(response).success).toBe(true);
  for (const raw of [
    { ...response, items: [{ ref, cells: { hidden: "private" } }] },
    { ...response, items: [{ ref, cells: { title: 12 } }] },
    { ...response, items: [{ ref, cells: { title: "Visible" }, extra: true }] },
    { ...response, total: 0 },
    { ...response, revision: "" },
  ])
    expect(schema.safeParse(raw).success).toBe(false);
});
