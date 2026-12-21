import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
export const t = messages("view.object-page", { en, ru });
export const pageLocales = { en: { title: en.object }, ru: { title: ru.object } };

const FIELD_LABELS = new Map<string, () => string>([
  ["status", () => t("field-status")],
  ["priority", () => t("field-priority")],
  ["kind", () => t("field-kind")],
  ["name", () => t("field-name")],
  ["title", () => t("field-title")],
  ["description", () => t("field-description")],
  ["body", () => t("field-body")],
  ["summary", () => t("field-summary")],
  ["context", () => t("field-context")],
  ["decision", () => t("field-decision")],
  ["consequences", () => t("field-consequences")],
  ["rationale", () => t("field-rationale")],
  ["statement", () => t("field-statement")],
  ["criterion", () => t("field-criterion")],
  ["goal", () => t("field-goal")],
  ["preconditions", () => t("field-preconditions")],
  ["postconditions", () => t("field-postconditions")],
]);

export function fieldLabel(name: string): string | undefined {
  return FIELD_LABELS.get(name)?.();
}

export const recordTabs = () => [
  { id: "records", label: t("records-tab") },
  { id: "about", label: t("about-tab") },
];
