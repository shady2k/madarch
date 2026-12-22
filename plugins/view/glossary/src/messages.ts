import { messages, type Dictionaries } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
export const t = messages("view.glossary", { en, ru });
export const pageLocales = { en: { title: en.title }, ru: { title: ru.title } };
export type FieldOwner = { readonly owner: string; readonly collection?: { readonly locales?: Dictionaries } };
const LOCAL = new Map<string, () => string>([
  ["identifier", () => t("field-identifier")],
  ["name", () => t("field-name")],
  ["definition", () => t("field-definition")],
  ["status", () => t("field-status")],
  ["synonyms", () => t("field-synonyms")],
  ["context", () => t("field-context")],
  ["ambiguous", () => t("field-ambiguous")],
]);
const lookupOwner = (key: string, d?: FieldOwner): string | undefined => {
  const locales = d?.collection?.locales;
  if (!d?.owner || !locales) return undefined;
  const hit = messages(`entity.${d.owner}`, locales)(key);
  return hit !== key ? hit : undefined;
};
export const ownerFieldLabel = (name: string, descriptor?: FieldOwner): string =>
  lookupOwner(`field-${encodeURIComponent(name)}`, descriptor) ?? LOCAL.get(name)?.() ?? name;
