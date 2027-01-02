import { z } from "zod";
import { t } from "./messages.ts";
import type { OperationDescriptor } from "@madarch/contract-operations";
import { jsonObject, type JsonValue, type UiComponentContext, type UiDataBinding } from "@madarch/contract-ui";

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function selectPath(value: JsonValue | undefined, path?: string): JsonValue | undefined {
  if (!path) return value;
  let current = value;
  for (const part of path.split(".")) {
    if (!part || UNSAFE_KEYS.has(part)) return undefined;
    const obj = jsonObject(current);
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
): Promise<{ readonly data?: JsonValue; readonly error?: string }> {
  if (!operations.some((op) => op.name === binding.operation)) {
    return { error: t("component-data-unavailable") };
  }
  try {
    const raw = await invoke(binding.operation, binding.input ?? {}, signal);
    const parsed = z.json().safeParse(raw);
    const data = parsed.success ? selectPath(parsed.data, binding.select) : undefined;
    return data === undefined ? {} : { data };
  } catch {
    return { error: t("component-data-unavailable") };
  }
}
