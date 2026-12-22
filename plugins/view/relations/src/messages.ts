import { messages, type Dictionaries } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const translate = messages("view.relations", { en, ru });
const EN_DICT: Readonly<Record<string, string>> = en;

export const t = translate;

export function relationLabel(type: string, locales?: Dictionaries, owner?: string): string {
  const key = `rel-${type}`;
  if (owner && locales?.en?.[key]) return messages(`entity.${owner}`, locales)(key);
  return Object.hasOwn(EN_DICT, key) ? translate(key) : type;
}
