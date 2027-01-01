import { describe, expect, test } from "bun:test";
import type { OperationDescriptor } from "../packages/contracts/operations/src/index.ts";
import { extractSchemaIdentity, isJsonValue, parseRawBodyItems } from "../packages/contracts/object/src/index.ts";
import {
  parseTarget,
  resolveCardReference,
  resolveGraphReference,
  resolveObjectBinding,
  selectLayout,
  targetHref,
  targetKey,
  validateLayout,
  type LayoutAvailable,
  type LayoutNode,
  type UiLayout,
  type UiObjectSchema,
} from "../packages/contracts/ui/src/index.ts";

const SCHEMA: UiObjectSchema = {
  entityType: "milestone",
  kind: "milestone",
  titleField: "name",
  fieldRules: {
    name: { type: "text" },
    status: { type: "value-set-value" },
    notes: { type: "text", format: "markdown" },
  },
  bodyFields: [{ field: "notes", format: "markdown" }],
  acceptsBlocks: true,
};

const AVAILABLE: LayoutAvailable = {
  formats: new Set(["text", "markdown", "mermaid", "archify", "likec4"]),
  extensions: new Set(["ext.work"]),
};

const VALID_LAYOUT: UiLayout = {
  version: "1.0.0",
  root: {
    kind: "group",
    instanceId: "root",
    axis: "column",
    children: [
      { kind: "region", instanceId: "r-title", region: "title" },
      {
        kind: "group",
        instanceId: "split",
        axis: "row",
        children: [
          { kind: "field", instanceId: "f-status", field: "status", format: "text" },
          { kind: "extension", instanceId: "e-work", extensionId: "ext.work" },
        ],
      },
      { kind: "region", instanceId: "r-props", region: "properties" },
      { kind: "region", instanceId: "r-body", region: "body" },
      { kind: "region", instanceId: "r-rels", region: "relations" },
    ],
  },
};

function makeOps(owner = "milestone"): OperationDescriptor[] {
  return [
    {
      name: "milestone.list",
      owner,
      description: "list",
      entityKind: "milestone",
      collection: {
        space: "work",
        label: "Milestones",
        columns: ["name"],
        schemaOperation: "milestone.schema",
        detail: { operation: "milestone.get", idField: "id", inputField: "id", entityField: "entity" },
      },
    },
    { name: "milestone.schema", owner, description: "schema", entityKind: "milestone" },
    { name: "milestone.get", owner, description: "get", entityKind: "milestone" },
  ];
}

describe("targetHref and parseTarget", () => {
  test("round-trips page and object targets with separate segment encoding and ?view=", () => {
    const objTarget = { kind: "object" as const, ref: { entityKind: "work.task", id: "tsk/1 2?#" }, view: "v/1" };
    const href = targetHref(objTarget);
    expect(href).toBe("#object/work.task/tsk%2F1%202%3F%23?view=v%2F1");
    expect(parseTarget(href)).toEqual(objTarget);

    const pageTarget = { kind: "page" as const, pageId: "home", view: "default" };
    expect(parseTarget(targetHref(pageTarget))).toEqual(pageTarget);
  });

  test("rejects malformed encoding, empty hash, wrong arity, and unknown prefixes", () => {
    expect(parseTarget("")).toBeUndefined();
    expect(parseTarget("#")).toBeUndefined();
    expect(parseTarget("#object/%E0%A4%A/id-1")).toBeUndefined();
    expect(parseTarget("#object/milestone/id-1?view=%E0%A4%A")).toBeUndefined();
    expect(parseTarget("#object/milestone/id-1/extra")).toBeUndefined();
    expect(parseTarget("#page/home/extra")).toBeUndefined();
    expect(parseTarget("#collection/milestone.list/ms-1")).toBeUndefined();
  });

  test("targetKey ignores view param so switching view does not duplicate tab", () => {
    const a = targetKey({ kind: "object", ref: { entityKind: "milestone", id: "ms-1" }, view: "v1" }, "work");
    const b = targetKey({ kind: "object", ref: { entityKind: "milestone", id: "ms-1" }, view: "v2" }, "work");
    const c = targetKey({ kind: "object", ref: { entityKind: "milestone", id: "ms-1" } }, "other");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

const resolveOperation = {
  name: "milestone.resolve",
  owner: "milestone",
  description: "resolve",
  entityKind: "milestone",
};

describe("resolveCardReference", () => {
  test("shares exact lookups on a route, without sharing across owners or routes", async () => {
    let requests = 0;
    const context = {
      operations: [...makeOps(), resolveOperation],
      signal: new AbortController().signal,
      invoke: () => {
        requests += 1;
        return Promise.resolve({ entity: { id: "result" } });
      },
    };
    const key = { name: "file", ownerId: "first" };
    const first = resolveCardReference(context, "milestone", key);
    expect(resolveCardReference(context, "milestone", { ownerId: "first", name: "file" })).toBe(first);
    await resolveCardReference(context, "milestone", { ...key, ownerId: "second" });
    await resolveCardReference({ ...context, signal: new AbortController().signal }, "milestone", key);
    expect(requests).toBe(3);
  });
});

test("looks up registered types without a type-specific operation and rejects ambiguous matches", async () => {
  const signal = new AbortController().signal;
  const key = { name: "Sample" };
  const operations = makeOps().map((op) => ({ ...op, entityType: "milestone" }));
  const invoke: Parameters<typeof resolveGraphReference>[0]["invoke"] = (name, input) => {
    expect(name).toBe("graph.search");
    expect(input).toEqual({ type: "milestone", fields: key, limit: 2 });
    return Promise.resolve({ items: [{ id: "one" }, { id: "two" }] });
  };
  expect(await resolveGraphReference({ operations, invoke }, "milestone", key, signal)).toBeUndefined();
});

describe("resolveGraphReference", () => {
  test("passes the exact key and owner and uses the returned card ID", async () => {
    const signal = new AbortController().signal;
    const key = { name: "Sample", ownerId: "workspace-owner" };
    const invoke: Parameters<typeof resolveGraphReference>[0]["invoke"] = (name, input, actualSignal) => {
      expect(name).toBe(resolveOperation.name);
      expect(input).toEqual(key);
      expect(actualSignal).toBe(signal);
      return Promise.resolve({ entity: { id: "actual/id" } });
    };
    expect(
      await resolveGraphReference({ operations: [...makeOps(), resolveOperation], invoke }, "milestone", key, signal),
    ).toEqual({ id: "actual/id", href: "#object/milestone/actual%2Fid" });
  });

  test("does not invent a card URL for absent entities or undiscoverable cards", async () => {
    const signal = new AbortController().signal;
    const key = { name: "Absent" };
    expect(
      await resolveGraphReference(
        { operations: [...makeOps(), resolveOperation], invoke: () => Promise.resolve(null) },
        "milestone",
        key,
        signal,
      ),
    ).toBeUndefined();
    let invoked = false;
    const invoke = () => {
      invoked = true;
      return Promise.resolve(null);
    };
    expect(
      await resolveGraphReference({ operations: [resolveOperation], invoke }, "milestone", key, signal),
    ).toBeUndefined();
    expect(invoked).toBe(false);
  });
});

describe("resolveObjectBinding", () => {
  test("resolves single confirmed owner and rejects ambiguity or missing ops", () => {
    const bound = resolveObjectBinding(makeOps(), "milestone");
    expect(bound?.owner).toBe("milestone");
    expect(bound?.schemaOperation).toBe("milestone.schema");
    expect(bound?.detail.operation).toBe("milestone.get");
    expect(resolveObjectBinding([...makeOps("milestone"), ...makeOps("rogue")], "milestone")).toBeUndefined();
    expect(resolveObjectBinding(makeOps().slice(0, 2), "milestone")).toBeUndefined();
  });
});

test("validateLayout accepts valid layout and selectLayout defaults to base when absent", () => {
  expect(validateLayout(VALID_LAYOUT, SCHEMA, AVAILABLE)).toEqual({ ok: true, layout: VALID_LAYOUT });
  expect(selectLayout(SCHEMA, AVAILABLE)).toEqual({ kind: "base" });
  expect(selectLayout({ ...SCHEMA, layout: VALID_LAYOUT }, AVAILABLE)).toEqual({
    kind: "custom",
    layout: VALID_LAYOUT,
  });
});

test("list layout requires only title and body without weakening card validation", () => {
  const title = { kind: "region", region: "title", instanceId: "title" } as const;
  const body = { kind: "region", region: "body", instanceId: "body" } as const;
  const layout: UiLayout = {
    version: "1.0.0",
    mode: "list",
    root: { kind: "group", axis: "column", instanceId: "root", children: [title, body] },
  };
  expect(validateLayout(layout, SCHEMA, AVAILABLE)).toEqual({ ok: true, layout });
  expect(validateLayout({ ...layout, mode: "card" }, SCHEMA, AVAILABLE)).toMatchObject({
    ok: false,
    reason: { code: "missing-region", detail: "properties" },
  });
  expect(validateLayout({ ...layout, root: title }, SCHEMA, AVAILABLE)).toMatchObject({
    ok: false,
    reason: { code: "missing-region", detail: "body" },
  });
  expect(validateLayout({ ...VALID_LAYOUT, mode: "list" }, SCHEMA, AVAILABLE)).toMatchObject({
    ok: false,
    reason: { code: "unexpected-region" },
  });
});

test("validateLayout rejects invalid version, unknown field, empty group, and unavailable extension", () => {
  expect(validateLayout({ ...VALID_LAYOUT, version: "2.0.0" }, SCHEMA, AVAILABLE).ok).toBe(false);
  const badField: UiLayout = {
    version: "1.0.0",
    root: {
      kind: "group",
      instanceId: "g",
      axis: "column",
      children: [
        { kind: "region", instanceId: "r1", region: "title" },
        { kind: "region", instanceId: "r2", region: "properties" },
        { kind: "region", instanceId: "r3", region: "body" },
        { kind: "region", instanceId: "r4", region: "relations" },
        { kind: "field", instanceId: "f1", field: "foreignField", format: "text" },
      ],
    },
  };
  const fieldRes = validateLayout(badField, SCHEMA, AVAILABLE);
  expect(fieldRes.ok).toBe(false);
  if (!fieldRes.ok) expect(fieldRes.reason.code).toBe("unknown-field");
  expect(
    validateLayout(
      { version: "1.0.0", root: { kind: "group", instanceId: "g", axis: "row", children: [] } },
      SCHEMA,
      AVAILABLE,
    ).ok,
  ).toBe(false);
  expect(validateLayout(VALID_LAYOUT, SCHEMA, { ...AVAILABLE, extensions: new Set() }).ok).toBe(false);
});

test("validateLayout rejects cycles, unsafe props/binding keys, and excessive depth", () => {
  const children: LayoutNode[] = [];
  const cyc: LayoutNode = { kind: "group", instanceId: "c1", axis: "column", children };
  children.push(cyc);
  const cycRes = validateLayout({ version: "1.0.0", root: cyc }, SCHEMA, AVAILABLE);
  expect(cycRes.ok).toBe(false);
  if (!cycRes.ok) expect(cycRes.reason.code).toBe("cycle");

  const withBinding = {
    version: "1.0.0",
    root: { kind: "region", instanceId: "r", region: "title", binding: { operation: "evil.op" } },
  };
  expect(validateLayout(withBinding, SCHEMA, AVAILABLE).ok).toBe(false);

  let deep: LayoutNode = { kind: "region", instanceId: "leaf", region: "title" };
  for (let i = 0; i < 18; i++) deep = { kind: "group", instanceId: `g-${String(i)}`, axis: "column", children: [deep] };
  const deepRes = validateLayout({ version: "1.0.0", root: deep }, SCHEMA, AVAILABLE);
  expect(deepRes.ok).toBe(false);
  if (!deepRes.ok) expect(deepRes.reason.code).toBe("depth-limit");
});

test("object contract validators validate schema presentation, body items, and finite JsonValue", () => {
  const id = extractSchemaIdentity(
    {
      entityType: "milestone",
      kind: "milestone",
      presentation: { version: "1.0.0", acceptsBlocks: true, bodyFields: [] },
    },
    "milestone",
  );
  expect(id?.presentation?.acceptsBlocks).toBe(true);
  expect(
    parseRawBodyItems({
      items: [{ kind: "embed", id: "e1", ref: { source: { entityKind: "milestone", id: "ms-1" } } }],
    }).length,
  ).toBe(1);
  expect(
    parseRawBodyItems({
      items: [{ kind: "embed", id: "e2", ref: { source: { entityKind: "milestone", id: "ms-1", extra: 1 } } }],
    }).length,
  ).toBe(0);
  expect(isJsonValue({ ok: [1, "a", true, null] })).toBe(true);
  expect(isJsonValue(Number.NaN)).toBe(false);
  expect(isJsonValue(JSON.parse('{"__proto__":{}}'))).toBe(false);
});
