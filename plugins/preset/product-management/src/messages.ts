import { messages, translateDefault } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

function withInverse<T extends Record<string, string>>(dictionary: T, prefix: string) {
  const inverses = Object.fromEntries(
    Object.entries(dictionary)
      .filter(([key]) => key.startsWith("rel-") && key.endsWith(":forward"))
      .map(([key, value]) => [`${key.slice(0, -7)}inverse`, `${prefix}${value}`]),
  );
  return { ...dictionary, ...inverses };
}
export const sectionKeys = (Object.keys(en) as (keyof typeof en)[]).filter((key) => key.startsWith("section-"));
export const presentation = {
  namespace: "preset.product-management",
  locales: { en: withInverse(en, "Incoming: "), ru: withInverse(ru, "Входящая: ") },
};
export const t = messages(presentation.namespace, presentation.locales);
export const sectionLabel = (key: (typeof sectionKeys)[number]) => translateDefault(presentation, key, en[key]);
