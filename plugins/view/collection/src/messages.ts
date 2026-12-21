import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
export const t = messages("view.collection", { en, ru });
export const pageLocales = { en: { title: en.collection }, ru: { title: ru.collection } };

const FIELD_LABELS = new Map<string, () => string>([
  ["title", () => t("field-title")],
  ["name", () => t("field-name")],
  ["status", () => t("field-status")],
  ["priority", () => t("field-priority")],
  ["kind", () => t("field-kind")],
  ["componentKind", () => t("field-componentKind")],
  ["type", () => t("field-type")],
  ["description", () => t("field-description")],
  ["summary", () => t("field-summary")],
  ["body", () => t("field-body")],
  ["tags", () => t("field-tags")],
  ["id", () => t("field-id")],
  ["entityType", () => t("field-entityType")],
  ["version", () => t("field-version")],
  ["createdAt", () => t("field-createdAt")],
  ["created_at", () => t("field-createdAt")],
  ["updatedAt", () => t("field-updatedAt")],
  ["updated_at", () => t("field-updatedAt")],
  ["updatedBy", () => t("field-updatedBy")],
  ["updated_by", () => t("field-updatedBy")],
  ["assignee", () => t("field-assignee")],
  ["tracker", () => t("field-tracker")],
  ["externalKey", () => t("field-externalKey")],
  ["date", () => t("field-date")],
  ["target_date", () => t("field-target_date")],
  ["due_date", () => t("field-due_date")],
  ["identifier", () => t("field-identifier")],
  ["path", () => t("field-path")],
  ["format", () => t("field-format")],
  ["owner", () => t("field-owner")],
  ["severity", () => t("field-severity")],
  ["category", () => t("field-category")],
  ["term", () => t("field-term")],
  ["statement", () => t("field-statement")],
  ["context", () => t("field-context")],
  ["decision", () => t("field-decision")],
  ["consequences", () => t("field-consequences")],
  ["rationale", () => t("field-rationale")],
  ["criterion", () => t("field-criterion")],
  ["goal", () => t("field-goal")],
  ["preconditions", () => t("field-preconditions")],
  ["postconditions", () => t("field-postconditions")],
  ["releaseVersion", () => t("field-releaseVersion")],
]);

export function commonFieldLabel(name: string): string | undefined {
  return FIELD_LABELS.get(name)?.();
}
