import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("page.logs", { en, ru });
export const pageLocales = (key: "title" | "events-title") => ({ en: { title: en[key] }, ru: { title: ru[key] } });
