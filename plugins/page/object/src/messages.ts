import { messages, type Dictionaries } from "@madarch/contract-i18n";
import {
  resolveRelationLabel,
  type UiPresentation,
  type UiRelationDirection,
  type UiRelationSourceMap,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const t = messages("page.object", { en, ru });
export const pageLocales = { en: { title: en.object }, ru: { title: ru.object } };

export function fieldLabel(name: string, owner: string, locales?: Dictionaries): string {
  const key = `field-${encodeURIComponent(name)}`;
  const label = locales && messages(`entity.${owner}`, locales)(key);
  return label && label !== key ? label : name;
}

function lookup(source: UiPresentation, key: string): string | undefined {
  const label = messages(source.namespace, source.locales)(key);
  return label === key ? undefined : label;
}

export function relationLabel(
  type: string,
  direction: UiRelationDirection,
  sources: UiRelationSourceMap,
  preset?: UiPresentation,
): string {
  return resolveRelationLabel(type, lookup, { direction, sources, ...(preset ? { preset } : {}) });
}
