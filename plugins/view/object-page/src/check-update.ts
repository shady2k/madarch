import { record, type UiComponentContext } from "@madarch/contract-ui";

export async function checkUpdate(
  context: Pick<UiComponentContext, "invoke" | "operations" | "signal">,
  prefix: string,
  id: string,
  original: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
) {
  const detail = context.operations.find(({ name }) => name === `${prefix}.list`)?.collection?.detail;
  if (!detail) return "update-conflict";
  const response = record(await context.invoke(detail.operation, { [detail.inputField]: id }, context.signal));
  const current = detail.entityField ? record(response?.[detail.entityField]) : response;
  if (!current) return "update-conflict";
  return compareUpdate(current, original, patch);
}

function compareUpdate(
  current: Readonly<Record<string, unknown>>,
  original: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
) {
  const fields = Object.keys(patch);
  const equal = (source: Readonly<Record<string, unknown>>, field: string) =>
    JSON.stringify(current[field]) === JSON.stringify(source[field]);
  if (fields.every((field) => equal(patch, field))) return "update-present";
  if (equal(original, "version") && fields.every((field) => equal(original, field))) return "update-absent";
  return "update-conflict";
}
