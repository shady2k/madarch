import { lookupLabel, messages, missingLabel, type Dictionaries } from "@madarch/contract-i18n";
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
  const plugin = `entity.${owner}`;
  return lookupLabel(plugin, locales, key) ?? missingLabel(plugin, key, "field");
}

function lookup(source: UiPresentation, key: string): string | undefined {
  return lookupLabel(source.namespace, source.locales, key);
}

export function relationLabel(
  type: string,
  direction: UiRelationDirection,
  sources: UiRelationSourceMap,
  owner?: string,
  preset?: UiPresentation,
): string {
  return resolveRelationLabel(type, lookup, {
    direction,
    sources,
    missing: missingLabel,
    ...(owner ? { owner } : {}),
    ...(preset ? { preset } : {}),
  });
}
