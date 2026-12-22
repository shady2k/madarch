import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
const dict: Readonly<Record<string, string>> = en;
const translate = messages("view.sources", { en, ru });
export const t = translate;
export const label = (key: string) => (Object.hasOwn(dict, key) ? translate(key) : key);
export const pageLocales = { en: { title: en.title }, ru: { title: ru.title } };
