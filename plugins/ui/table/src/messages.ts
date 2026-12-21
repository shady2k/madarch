import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("ui.table", { en, ru });

const COLUMN_LABELS = new Map<string, () => string>([
  ["title", () => t("field-title")],
  ["name", () => t("field-name")],
  ["status", () => t("field-status")],
  ["priority", () => t("field-priority")],
  ["kind", () => t("field-kind")],
  ["componentKind", () => t("field-componentKind")],
  ["type", () => t("field-type")],
  ["date", () => t("field-date")],
  ["target_date", () => t("field-target_date")],
  ["format", () => t("field-format")],
  ["description", () => t("field-description")],
  ["summary", () => t("field-summary")],
  ["path", () => t("field-path")],
  ["lines", () => t("field-lines")],
  ["bytes", () => t("field-bytes")],
  ["owner", () => t("field-owner")],
  ["space", () => t("field-space")],
  ["id", () => t("field-id")],
  ["severity", () => t("field-severity")],
  ["state", () => t("field-state")],
  ["category", () => t("field-category")],
  ["version", () => t("field-version")],
  ["label", () => t("field-label")],
  ["value", () => t("field-value")],
  ["source", () => t("field-source")],
  ["created_at", () => t("field-created_at")],
  ["updated_at", () => t("field-updated_at")],
  ["term", () => t("field-term")],
  ["statement", () => t("field-statement")],
  ["releaseVersion", () => t("field-releaseVersion")],
]);

export function columnLabel(column: string): string | undefined {
  return COLUMN_LABELS.get(column)?.();
}
