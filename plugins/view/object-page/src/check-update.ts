import { createRequestId, invokeFormWrite, record, type UiComponentContext } from "@madarch/contract-ui";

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

const versionedEntities = new Set(["task", "adr", "component", "diagram"]);
export function prepareUpdate(prefix: string, id: string, version: unknown, patch: Record<string, unknown>) {
  if (!versionedEntities.has(prefix)) return { requestId: createRequestId(), id, patch };
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return null;
  return { requestId: createRequestId(), id, expectedVersion: version, patch };
}
export type UpdateInput = NonNullable<ReturnType<typeof prepareUpdate>>;
export async function sendUpdate(context: UiComponentContext, prefix: string, input: UpdateInput) {
  const state = { conflict: false };
  const outcome = await invokeFormWrite(async () => {
    const result = await context.invoke(`${prefix}.update`, input, context.signal);
    const receipt = record(result);
    state.conflict = receipt?.outcome === "rolled_back" && receipt.conflict === "version";
    return result;
  });
  return state.conflict ? "conflict" : outcome;
}
