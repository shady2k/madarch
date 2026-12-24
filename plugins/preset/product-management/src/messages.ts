import { messages, translateDefault } from "@madarch/contract-i18n";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

function withInverse(dictionary: Record<string, string> & { "relation-inverse": string }) {
  const inverses = Object.fromEntries(
    Object.entries(dictionary)
      .filter(([key]) => key.startsWith("rel-") && key.endsWith(":forward"))
      .map(([key, value]) => [`${key.slice(0, -7)}inverse`, `${dictionary["relation-inverse"]}${value}`]),
  );
  return { ...inverses, ...dictionary };
}
export const presentation = {
  namespace: "preset.product-management",
  locales: { en: withInverse(en), ru: withInverse(ru) },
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
