import { messages, type Dictionaries } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
const translate = messages("view.object-page", { en, ru });
const EN_DICT: Readonly<Record<string, string>> = en;
export const t = translate;
export const pageLocales = { en: { title: en.object }, ru: { title: ru.object } };

const SYSTEM_KEY_ALIAS: Readonly<Record<string, string>> = {
  created_at: "createdAt",
  updated_at: "updatedAt",
  updated_by: "updatedBy",
};

type DisplayOwner = { readonly owner: string; readonly metadata?: { readonly locales?: Dictionaries } };

export function displayLabel(name: string, { owner, metadata }: DisplayOwner, fallback = name): string {
  const key = `field-${encodeURIComponent(name)}`;
  const label = metadata?.locales && messages(`entity.${owner}`, metadata.locales)(key);
  if (label && label !== key) return label;
  const sysKey = `field-${SYSTEM_KEY_ALIAS[name] ?? name}`;
  return Object.hasOwn(EN_DICT, sysKey) ? translate(sysKey) : fallback;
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
