import { citationGroundingSchema } from "@madarch/contract-graph/operations";
import type { OperationSchema } from "@madarch/contract-operations";
import {
  closed,
  emptyInput,
  evidenceInput,
  expectedVersion,
  integerInput,
  nonBlank,
  pageInput,
  provenanceInput,
  text,
} from "./input-schema.ts";
import { batchInput } from "./batch.ts";
import { closedListSchema } from "./list-query.ts";
import { requiredCreateFields, type EntitySchema } from "./schema.ts";

const int = integerInput(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
const strings = { type: "array", items: text } as const;
const nonEmpty = { ...text, minLength: 1 } as const;
const fieldsByType = {
  text,
  path: nonEmpty,
  timestamp: text,
  "git-remote": nonEmpty,
  "value-set-value": nonEmpty,
  integer: int,
  bigint: { anyOf: [int, { ...text, pattern: "^-?\\d+$" }] },
  boolean: { type: "boolean" },
  "text-list": strings,
  "record-list": { type: "array" },
} as const;
function enumInput(f: EntitySchema["fields"][string], values: readonly string[]): OperationSchema {
  return {
    type: f.nullable ? ["string", "null"] : "string",
    enum: [...values, ...(f.nullable ? [null] : [])],
  };
}
const fieldShape = (f: EntitySchema["fields"][string], key: boolean, loose: boolean) =>
  key && !loose ? nonBlank : fieldsByType[f.type];
function fieldInput(f: EntitySchema["fields"][string], key: boolean, loose = false): OperationSchema {
  if (f.values) return enumInput(f, f.values);
  if (f.type === "record-list") {
    const parts = Object.entries(f.recordFields ?? {});
    const rows = closed(
      Object.fromEntries(parts.map(([name, part]) => [name, fieldInput(part, false)])),
      parts.filter(([, part]) => !part.nullable).map(([name]) => name),
    );
    return { type: f.nullable ? ["array", "null"] : "array", items: rows };
  }
  const shape = fieldShape(f, key, loose);
  if (!f.nullable) return shape;
  if ("anyOf" in shape) return { anyOf: [...shape.anyOf, { type: "null" }] };
  return { ...shape, type: [shape.type, "null"] };
}
const requestId = nonBlank;
export const entityReadInput = closed({ id: nonBlank }, ["id"]);
export const entityDeleteInput = closed({ id: nonBlank, requestId, expectedVersion }, [
  "id",
  "requestId",
  "expectedVersion",
]);
export const entityReconcileInput = closed(
  {
    id: nonBlank,
    requestId,
    ownerId: nonBlank,
    expectedVersion,
    ownerEvidence: evidenceInput,
  },
  ["id", "requestId", "ownerId", "expectedVersion"],
);
const nodeMetadata = {
  id: nonBlank,
  title: text,
  entityType: text,
  version: int,
  createdAt: text,
  updatedAt: text,
  updatedBy: text,
};

function resolveInput(s: EntitySchema): OperationSchema {
  const owner = s.keyEdge ? { ownerId: nonBlank } : {};
  const byKey = (keys: readonly string[], extra: readonly string[] = []) =>
    closed(
      {
        ...owner,
        ...Object.fromEntries([...keys, ...extra].map((k) => [k, nonBlank])),
      },
      [...keys],
    );
  const current = byKey(
    s.key,
    (s.legacyKey ?? []).filter((k) => !s.key.includes(k)),
  );
  return s.legacyKey ? { anyOf: [current, byKey(s.legacyKey)] } : current;
}

function writeInput(s: EntitySchema, fields: Readonly<Record<string, OperationSchema>>) {
  const required = Object.entries(s.relations.required ?? {});
  const requiredRelations = closed(
    Object.fromEntries(
      required.map(([name, { count }]) => [
        name,
        {
          type: "array",
          items: nonBlank,
          minItems: count,
          maxItems: count,
        },
      ]),
    ),
    required.map(([name]) => name),
  );
  return closed(
    {
      ...provenanceInput,
      ...(s.structuralGrounding && {
        evidence: { anyOf: [...evidenceInput.anyOf, citationGroundingSchema("structural")] },
      }),
      ...fields,
      requestId,
      ...(required.length ? { requiredRelations } : {}),
      ...(s.keyEdge ? { ownerId: nonBlank, ownerEvidence: evidenceInput } : {}),
    },
    [
      "requestId",
      ...(required.length ? ["requiredRelations"] : []),
      ...requiredCreateFields(s),
      ...(s.keyEdge && !s.keyEdge.optional ? ["ownerId"] : []),
    ],
  );
}

export function entityInputs(s: EntitySchema) {
  const fields = Object.fromEntries(
    Object.entries(s.fields).map(([k, f]) => [
      k,
      fieldInput(f, s.key.includes(k), k === "identifier" && s.idPrefix !== undefined),
    ]),
  );
  // Object.is compares scalar values; an input array or object cannot match a stored value by identity.
  const filters = Object.fromEntries(
    Object.entries(s.fields).map(([k, f]) => [
      k,
      f.type === "text-list" || f.type === "record-list" ? { type: "null" } : fieldInput(f, false),
    ]),
  );
  const pagination = {
    ...pageInput,
    where: closed({ ...nodeMetadata, ...provenanceInput, ...filters }),
  };
  const write = writeInput(s, fields);
  const patch = closed({
    ...provenanceInput,
    ...Object.fromEntries(Object.entries(fields).filter(([k]) => s.legacyKey || !s.key.includes(k))),
  });
  return {
    schema: emptyInput,
    get: entityReadInput,
    resolve: resolveInput(s),
    list: closedListSchema(pagination),
    search: closed({ ...pagination, query: nonBlank }, ["query"]),
    create: write,
    upsert: write,
    upsertBatch: batchInput(write),
    update: closed({ id: nonBlank, requestId, expectedVersion, patch }, ["id", "requestId", "patch"]),
    delete: entityDeleteInput,
    reconcile: entityReconcileInput,
  };
}
