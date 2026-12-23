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

function updateInput() {
  const fields = Object.entries(schema.fields).filter(([name]) => !schema.key.some((key) => key === name));
  const properties = Object.fromEntries(fields.map(([name, field]) => [name, textField(name, field)]));
  return {
    type: "object",
    additionalProperties: false,
    required: ["id", "requestId", "patch"],
    properties: {
      id: nonBlank,
      requestId: nonBlank,
      expectedVersion: { ...safeInteger, minimum: 1 },
      patch: { type: "object", additionalProperties: false, properties: { ...provenance, ...properties } },
    },
  } as const;
}

export const operationSchemas = [updateInput()] as const;
