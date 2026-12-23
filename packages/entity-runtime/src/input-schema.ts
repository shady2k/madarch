import type { OperationSchema } from "@madarch/contract-operations";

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
export const pageInput = { limit: integerInput(1, 500), offset: integerInput(0, 100000) };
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

type CreateData = Readonly<Record<string, unknown>> & { requestId: string; id?: string };
export function unpackCreate(raw: unknown) {
  const data = raw as CreateData;
  return { requestId: data.requestId, id: data.id, data };
}

export function withPage<T extends { limit: number; offset: number }>(raw: unknown): T {
  const input = raw as Omit<T, "limit" | "offset"> & Partial<Pick<T, "limit" | "offset">>;
  return { ...input, limit: input.limit ?? 100, offset: input.offset ?? 0 } as T;
}
