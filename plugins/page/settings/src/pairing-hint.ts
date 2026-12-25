import type { UiComponentContext } from "@madarch/contract-ui";
import { hasOperation, pairingOperation } from "./pairing-ops.ts";

function hintName(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "";
  const name = (value as { readonly name?: unknown }).name;
  return typeof name === "string" ? name.trim() : "";
}

export async function loadPairingHint(context: UiComponentContext, code: string): Promise<string> {
  if (!hasOperation(context, "auth.pairing.hint") && !hasOperation(context, "pairing.hint")) return "";
  try {
    return hintName(await context.invoke(pairingOperation(context, "hint"), { code }, context.signal));
  } catch {
    return "";
  }
}
