import { record, type UiComponentContext } from "@madarch/contract-ui";
import { readRows } from "./projection.ts";
import type { ParsedSchema } from "./schema-form.ts";

type CreateIdentity = Pick<ParsedSchema, "prefix" | "key" | "ownerKey">;

function resolveInput(schema: CreateIdentity, input: Readonly<Record<string, unknown>>) {
  if (!schema.key.length) return undefined;
  const keys = [...schema.key];
  if (schema.ownerKey && (schema.ownerKey === "required" || Object.hasOwn(input, "ownerId"))) keys.push("ownerId");
  if (keys.some((key) => input[key] === undefined)) return undefined;
  return Object.fromEntries(keys.map((key) => [key, input[key]]));
}

function detailOf(context: Pick<UiComponentContext, "operations">, prefix: string) {
  return context.operations.find(({ name }) => name === `${prefix}.list`)?.collection?.detail;
}

async function checkAssignedId(
  context: Pick<UiComponentContext, "invoke" | "operations" | "signal">,
  prefix: string,
  id: string,
) {
  const detail = detailOf(context, prefix);
  if (!detail) return "create-unconfirmed";
  const result = await context.invoke(detail.operation, { [detail.inputField]: id }, context.signal);
  if (result === null) return "create-absent";
  const response = record(result);
  if (!response) return "create-unconfirmed";
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  return entity?.[detail.idField] === id ? "create-present" : "create-unconfirmed";
}

export async function checkCreate(
  context: Pick<UiComponentContext, "invoke" | "operations" | "signal">,
  schema: CreateIdentity,
  input: Readonly<Record<string, unknown>>,
) {
  const { prefix } = schema;
  if (typeof input.id === "string") return checkAssignedId(context, prefix, input.id);
  const resolve = `${prefix}.resolve`;
  const fields = { ...input };
  delete fields.requestId;
  const key = resolveInput(schema, fields);
  if (key && context.operations.some(({ name }) => name === resolve)) {
    const result = await context.invoke(resolve, key, context.signal);
    if (result === null) return "create-absent";
    return record(result)?.entity ? "create-present" : "create-unconfirmed";
  }
  const rows = await readRows(context, `${prefix}.list`, {}, true);
  const matches = rows.some((row) =>
    Object.entries(fields).every(([field, value]) => JSON.stringify(row[field]) === JSON.stringify(value)),
  );
  return matches ? "create-present" : "create-unconfirmed";
}
