import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const tr = messages("view.automations", { en, ru });
export const [t, pageLocales] = [tr, { en: { title: en.title }, ru: { title: ru.title } }];
export const tKey = (key: string | undefined, fallback: string) => (key && Object.hasOwn(en, key) ? tr(key) : fallback);
