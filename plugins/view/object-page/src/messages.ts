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
  ["componentKind", () => t("field-componentKind")],
  ["path", () => t("field-path")],
  ["format", () => t("field-format")],
  ["owner", () => t("field-owner")],
  ["severity", () => t("field-severity")],
  ["category", () => t("field-category")],
  ["term", () => t("field-term")],
  ["releaseVersion", () => t("field-releaseVersion")],
]);

const RELATION_LABELS = new Map<string, () => string>([
  ["partOf", () => t("rel-partOf")],
  ["part_of", () => t("rel-partOf")],
  ["implements", () => t("rel-implements")],
  ["dependsOn", () => t("rel-dependsOn")],
  ["depends_on", () => t("rel-dependsOn")],
  ["blocks", () => t("rel-blocks")],
  ["relatesTo", () => t("rel-relatesTo")],
  ["relates_to", () => t("rel-relatesTo")],
  ["satisfies", () => t("rel-satisfies")],
  ["verifies", () => t("rel-verifies")],
  ["documents", () => t("rel-documents")],
  ["owns", () => t("rel-owns")],
  ["contains", () => t("rel-contains")],
  ["calls", () => t("rel-calls")],
  ["references", () => t("rel-references")],
  ["supersedes", () => t("rel-supersedes")],
  ["addresses", () => t("rel-addresses")],
  ["belongsTo", () => t("rel-belongsTo")],
  ["belongs_to", () => t("rel-belongsTo")],
  ["uses", () => t("rel-uses")],
  ["produces", () => t("rel-produces")],
  ["consumes", () => t("rel-consumes")],
]);

export function fieldLabel(name: string): string | undefined {
  return FIELD_LABELS.get(name)?.();
}

export function relationLabel(type: string): string {
  return RELATION_LABELS.get(type)?.() ?? type;
}

export const recordTabs = () => [
  { id: "records", label: t("records-tab") },
  { id: "about", label: t("about-tab") },
];
