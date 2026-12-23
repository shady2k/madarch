import { schema } from "./schema.ts";

const nonBlank = { type: "string", pattern: "\\S" } as const;
const safeInteger = { type: "integer", minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER } as const;
const evidence = {
  type: "object",
  additionalProperties: false,
  properties: {
    source: nonBlank,
    path: nonBlank,
    commitSha: nonBlank,
    digest: nonBlank,
    verifiedAt: nonBlank,
    lineStart: safeInteger,
    lineEnd: safeInteger,
  },
  required: ["source", "path", "commitSha", "digest", "verifiedAt", "lineStart", "lineEnd"],
} as const;
const provenance = {
  evidence: { anyOf: [nonBlank, evidence] },
  validFrom: nonBlank,
  verifiedAt: nonBlank,
  commitSha: nonBlank,
  producerId: nonBlank,
  fillMode: { type: "string", enum: ["deterministic", "agent"] },
} as const;

function textField(name: string, field: { readonly type: string; readonly nullable?: boolean }) {
  if (field.type !== "text") throw new Error(`Expected a text field: ${name}`);
  return { type: field.nullable ? ["string", "null"] : "string" };
}

const fields = Object.entries(schema.fields);
const properties = Object.fromEntries(fields.map(([name, field]) => [name, textField(name, field)]));
const requestId = nonBlank;

export const createInput = {
  type: "object",
  additionalProperties: false,
  required: ["requestId", ...fields.filter(([, field]) => !("nullable" in field)).map(([name]) => name)],
  properties: { ...provenance, ...properties, requestId },
} as const;

function patchProperties() {
  const keys = new Set<string>(schema.key);
  return Object.fromEntries(Object.entries(properties).filter(([name]) => !keys.has(name)));
}

function updateInput() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["id", "requestId", "patch"],
    properties: {
      id: nonBlank,
      requestId,
      expectedVersion: { ...safeInteger, minimum: 1 },
      patch: { type: "object", additionalProperties: false, properties: { ...provenance, ...patchProperties() } },
    },
  } as const;
}

export const updateSchema = updateInput();
export const operationSchemas = [updateSchema, createInput] as const;
