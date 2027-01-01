import { isJsonValue, type JsonValue } from "@madarch/contract-object";
import type { OperationSchema } from "@madarch/contract-operations";
import { z } from "zod";
import { isRecord } from "./graph.ts";
import { string } from "./schema.ts";

export const text = { type: "string" } as const;
export const nonBlank = { ...text, pattern: "\\S" } as const;
export const entityIdInput = { ...text, pattern: "^[a-z0-9][a-z0-9._:-]*$" } as const;
export const integerInput = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum }) as const;
export const choices = (values: readonly string[]) => ({ ...text, enum: values });
export const closed = (properties: Readonly<Record<string, OperationSchema>>, required: readonly string[] = []) =>
  ({ type: "object", additionalProperties: false, properties, required }) as const;
const evidenceFields = {
  source: nonBlank,
  path: nonBlank,
  commitSha: nonBlank,
  digest: nonBlank,
  verifiedAt: nonBlank,
  lineStart: integerInput(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
  lineEnd: integerInput(Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
};
export const evidenceInput = { anyOf: [nonBlank, closed(evidenceFields, Object.keys(evidenceFields))] } as const;
export const evidenceWithOptionalVerification = {
  anyOf: [
    nonBlank,
    closed(
      evidenceFields,
      Object.keys(evidenceFields).filter((k) => k !== "verifiedAt"),
    ),
  ],
} as const;
export const provenanceInput = {
  evidence: evidenceInput,
  validFrom: nonBlank,
  verifiedAt: nonBlank,
  commitSha: nonBlank,
  producerId: nonBlank,
  fillMode: choices(["deterministic", "agent"]),
};
export const expectedVersion = integerInput(1, Number.MAX_SAFE_INTEGER);
export const pageInput = { limit: integerInput(1, 500), offset: integerInput(0, Number.MAX_SAFE_INTEGER) };
export const emptyInput = closed({});
export const idInput = closed({ id: entityIdInput }, ["id"]);
export const searchInput = closed({ query: nonBlank, limit: integerInput(1, 200) }, ["query"]);
export const entityProperties = {
  ...provenanceInput,
  title: nonBlank,
  summary: text,
  body: text,
  tags: { type: "array", items: nonBlank } as const,
};
export const createInput = (fields: Readonly<Record<string, OperationSchema>>, required: readonly string[]) =>
  closed({ ...fields, id: entityIdInput, requestId: nonBlank }, ["requestId", ...required]);
export const updateInput = (fields: Readonly<Record<string, OperationSchema>>) =>
  closed({ id: entityIdInput, requestId: nonBlank, expectedVersion, patch: closed(fields) }, [
    "id",
    "requestId",
    "patch",
  ]);

const createFields = z.custom<Readonly<Record<string, JsonValue | undefined>>>(
  (value) =>
    isRecord(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    isJsonValue(Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined))),
);

export function unpackCreate(raw: Parameters<typeof createFields.safeParse>[0]) {
  const parsed = createFields.safeParse(raw);
  if (!parsed.success) throw new Error("Expected object with JSON fields");
  const data = parsed.data;
  const { requestId, id } = data;
  return { requestId: string(requestId), id: id === undefined ? undefined : string(id), data };
}

export function withPage<T extends { limit?: number; offset?: number }>(input: T) {
  return { ...input, limit: input.limit ?? 100, offset: input.offset ?? 0 };
}
