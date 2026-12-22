import { messages, type Dictionaries } from "@madarch/contract-i18n";
import { t } from "./messages.ts";

// Temporary fallback until ALX-5191 (statement) and a shared system-field dictionary land.
const FALLBACK_FIELD_LABELS = new Map<string, () => string>([
  ["acceptance", () => t("field-acceptance")],
  ["author", () => t("field-author")],
  ["authorKind", () => t("field-authorKind")],
  ["createdAt", () => t("field-createdAt")],
  ["entityType", () => t("field-entityType")],
  ["freshness", () => t("field-freshness")],
  ["id", () => t("field-id")],
  ["order", () => t("field-order")],
  ["page", () => t("field-page")],
  ["section", () => t("field-section")],
  ["staleReason", () => t("field-staleReason")],
  ["support", () => t("field-support")],
  ["updatedAt", () => t("field-updatedAt")],
  ["updatedBy", () => t("field-updatedBy")],
  ["version", () => t("field-version")],
]);

export function catalogFieldLabel(owner: string, locales: Dictionaries | undefined, name: string): string {
  const key = `field-${encodeURIComponent(name)}`;
  if (locales) {
    const label = messages(`entity.${owner}`, locales)(key);
    if (label !== key) return label;
  }
  return FALLBACK_FIELD_LABELS.get(name)?.() ?? name;
}
