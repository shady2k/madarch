import { messages, type Dictionaries } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
const translate = messages("view.object-page", { en, ru });
const EN_DICT: Readonly<Record<string, string>> = en;
export const t = translate;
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

export function legacyFieldLabel(name: string): string | undefined {
  return FIELD_LABELS.get(name)?.();
}

type DisplayOwner = { readonly owner: string; readonly metadata?: { readonly locales?: Dictionaries } };

export function displayLabel(name: string, { owner, metadata }: DisplayOwner, fallback = name): string {
  const key = `field-${encodeURIComponent(name)}`;
  const label = metadata?.locales && messages(`entity.${owner}`, metadata.locales)(key);
  if (label && label !== key) return label;
  return legacyFieldLabel(name) ?? fallback;
}

export function relationLabel(type: string, locales?: Dictionaries, owner?: string): string {
  const key = `rel-${type}`;
  if (owner && locales?.en?.[key]) return messages(`entity.${owner}`, locales)(key);
  return Object.hasOwn(EN_DICT, key) ? translate(key) : type;
}

export const recordTabs = () => [
  { id: "records", label: t("records-tab") },
  { id: "about", label: t("about-tab") },
];
