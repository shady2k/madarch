import { messages, type Dictionaries } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("view.collection", { en, ru });
export const pageLocales = { en: { title: en.collection }, ru: { title: ru.collection } };

// Temporary fallback until a shared system-field dictionary lands in contracts.
const SYSTEM_FIELD_LABELS = new Map<string, () => string>([
  ["id", () => t("field-id")],
  ["entityType", () => t("field-entityType")],
  ["version", () => t("field-version")],
  ["createdAt", () => t("field-createdAt")],
  ["created_at", () => t("field-createdAt")],
  ["updatedAt", () => t("field-updatedAt")],
  ["updated_at", () => t("field-updatedAt")],
  ["updatedBy", () => t("field-updatedBy")],
  ["updated_by", () => t("field-updatedBy")],
]);

export function ownerFieldLabel(owner: string, locales: Dictionaries | undefined, key: string): string {
  const fieldKey = `field-${encodeURIComponent(key)}`;
  if (locales) {
    const label = messages(`entity.${owner}`, locales)(fieldKey);
    if (label !== fieldKey) return label;
  }
  return SYSTEM_FIELD_LABELS.get(key)?.() ?? key;
}
