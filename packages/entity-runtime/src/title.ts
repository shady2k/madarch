import { PublicOperationError } from "@madarch/contract-operations";
import type { EntitySchema } from "./schema.ts";

const EXEMPT_KINDS = new Set(["ops.host", "ops.environment", "ops.deployment", "ops.release"]);
const SLUG_RES = [
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[a-z]{2,10}-\d{2,}(?:-[a-z0-9]+)*$/i,
  /^[\p{L}\p{N}]+(?:_[\p{L}\p{N}]+)+$/u,
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/,
  /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+){2,}$/u,
];
const ID_TAIL_RE = /^[a-z0-9-]+$/i;

export type TitleSchema = Pick<EntitySchema, "kind" | "titleField" | "fields" | "idPrefix" | "systemConfig">;

export function isHumanTitleValidated(s: TitleSchema): boolean {
  if (s.systemConfig === true) return false;
  if (s.kind.startsWith("code.") || s.kind.startsWith("view.") || EXEMPT_KINDS.has(s.kind)) return false;
  return s.fields[s.titleField]?.type === "text";
}

const hasRawIdPrefix = (value: string, idPrefix?: string): boolean =>
  Boolean(idPrefix && value.startsWith(idPrefix) && ID_TAIL_RE.test(value.slice(idPrefix.length)));

export function isTechnicalSlugTitle(value: string, idPrefix?: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  return hasRawIdPrefix(trimmed, idPrefix) || SLUG_RES.some((re) => re.test(trimmed));
}

export function assertHumanTitle(s: TitleSchema, value: unknown): void {
  if (!isHumanTitleValidated(s) || typeof value !== "string") return;
  if (isTechnicalSlugTitle(value, s.idPrefix)) {
    const reason = "Technical slug or ID is not allowed.";
    const fix = "Provide a short human-readable title.";
    throw new PublicOperationError(
      "validation",
      `Invalid ${s.titleField}: technical slug or ID is not allowed. ${fix}`,
      [{ path: `/${s.titleField}`, code: "validation", message: reason, fix }],
    );
  }
}
