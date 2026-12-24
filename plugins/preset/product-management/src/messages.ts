import { messages, translateDefault } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const presentation = {
  namespace: "preset.product-management",
  locales: { en, ru },
};
export const t = messages(presentation.namespace, presentation.locales);

type EntitySection<Key> = Key extends `section-${infer Kind}` ? Kind : never;

type SectionKind = EntitySection<keyof typeof en>;

export function hasEntitySection(id: string): id is SectionKind {
  return Object.hasOwn(en, `section-${id}`);
}

export function entitySectionLabel(kind: SectionKind): string {
  const key = `section-${kind}` as const;
  return translateDefault(presentation, key, en[key]);
}
