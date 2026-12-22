import { t } from "./messages.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import { record, type UiComponentContext, type UiDataBinding } from "@madarch/contract-ui";

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function selectPath(value: unknown, path?: string): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const part of path.split(".")) {
    if (!part || UNSAFE_KEYS.has(part)) return undefined;
    const obj = record(current);
    if (!obj || !Object.hasOwn(obj, part)) return undefined;
    current = obj[part];
  }
  return current;
}

export async function resolveBinding(
  binding: UiDataBinding,
  operations: readonly OperationDescriptor[],
  invoke: UiComponentContext["invoke"],
  signal: AbortSignal,
): Promise<{ readonly data?: unknown; readonly error?: string }> {
  if (!operations.some((op) => op.name === binding.operation)) {
    return { error: t("component-data-unavailable") };
  }
  try {
    const raw = await invoke(binding.operation, binding.input ?? {}, signal);
    return { data: selectPath(raw, binding.select) };
  } catch {
    return { error: t("component-data-unavailable") };
  }
}
