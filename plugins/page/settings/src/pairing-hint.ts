import { jsonObject, type JsonObject, type JsonValue, type UiComponentContext } from "@madarch/contract-ui";
import { hasOperation, pairingOperation } from "./pairing-ops.ts";

export type PairingHintResult =
  | { readonly status: "found"; readonly name: string }
  | { readonly status: "missing" }
  | { readonly status: "unavailable" };

function hasHintOperation(context: UiComponentContext): boolean {
  return hasOperation(context, "auth.pairing.hint") || hasOperation(context, "pairing.hint");
}

type Json = JsonValue | undefined;

function trimmedName(value: Json): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseHintRecord(raw: JsonObject): PairingHintResult {
  if (raw.pending === false) return { status: "missing" };
  const name = trimmedName(raw.name);
  if (raw.pending === true || name) return { status: "found", name };
  return { status: "unavailable" };
}

function parseHintResult(value: Json): PairingHintResult {
  if (typeof value === "string") {
    const name = value.trim();
    return name ? { status: "found", name } : { status: "unavailable" };
  }
  const raw = jsonObject(value);
  return raw ? parseHintRecord(raw) : { status: "unavailable" };
}

export async function lookupPairingHint(context: UiComponentContext, code: string): Promise<PairingHintResult> {
  if (!hasHintOperation(context)) return { status: "unavailable" };
  try {
    const raw = (await context.invoke(pairingOperation(context, "hint"), { code }, context.signal)) as Json;
    return parseHintResult(raw);
  } catch (error) {
    if (typeof error === "object" && error !== null && "status" in error && error.status === 404) {
      return { status: "missing" };
    }
    return { status: "unavailable" };
  }
}

export async function loadPairingHint(context: UiComponentContext, code: string): Promise<string> {
  const result = await lookupPairingHint(context, code);
  return result.status === "found" ? result.name : "";
}
