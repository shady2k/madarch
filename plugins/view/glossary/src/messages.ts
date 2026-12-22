import { enumLabel, messages, type Dictionaries } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const tr = messages("view.glossary", { en, ru });
export const t = tr;
export const tKey = (k: string, v?: Record<string, string | number>) => (Object.hasOwn(en, k) ? tr(k, v) : undefined);
export const pageLocales = { en: { title: en.title }, ru: { title: ru.title } };
export type FieldOwner = { readonly owner: string; readonly collection?: { readonly locales?: Dictionaries } };
export const ownerFieldLabel = (name: string, d?: FieldOwner) => {
  const k = `field-${encodeURIComponent(name)}`;
  const hit = d?.owner && d.collection?.locales ? messages(`entity.${d.owner}`, d.collection.locales)(k) : k;
  return hit !== k ? hit : name;
};
export const ownerValueLabel = (v: string, d?: FieldOwner) =>
  d?.owner ? enumLabel(d.owner, d.collection?.locales, v) : v;
