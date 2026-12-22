import { messages } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

const translate = messages("nav.sidebar", { en, ru });
const EN_DICT: Readonly<Record<string, string>> = en;

export const t = translate;

export function areaTitle(areaId: string): string {
  const key = `area-${areaId}`;
  return Object.hasOwn(EN_DICT, key) ? translate(key) : translate("area-other");
}
