import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";
export const presentation = { namespace: "preset.product-management", locales: { en, ru } };
export const t = messages(presentation.namespace, presentation.locales);
