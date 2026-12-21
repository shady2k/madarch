import { record, type UiComponentContext } from "@madarch/contract-ui";
import { readRows } from "./projection.ts";

export async function checkCreate(
  context: Pick<UiComponentContext, "invoke" | "operations" | "signal">,
  prefix: string,
  input: Readonly<Record<string, unknown>>,
) {
  const resolve = `${prefix}.resolve`;
  const fields = { ...input };
  delete fields.requestId;
  if (context.operations.some(({ name }) => name === resolve)) {
    const result = await context.invoke(resolve, fields, context.signal);
    if (result === null) return "create-absent";
    return record(result)?.entity ? "create-present" : "create-unconfirmed";
  }
  const rows = await readRows(context, `${prefix}.list`, {}, true);
  const matches = rows.some((row) =>
    Object.entries(fields).every(([field, value]) => JSON.stringify(row[field]) === JSON.stringify(value)),
  );
  return matches ? "create-present" : "create-unconfirmed";
}
