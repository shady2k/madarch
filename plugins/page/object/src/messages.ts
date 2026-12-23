import { messages, type Dictionaries } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const pageLocales: Dictionaries = { en, ru };
export const t = messages("page.object", pageLocales);
