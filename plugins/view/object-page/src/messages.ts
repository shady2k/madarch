import { messages, type Dictionaries } from "@madarch/contract-i18n";
import {
  readPresentation,
  relationSources,
  resolveRelationLabel,
  type UiPresentation,
  type UiRelationDirection,
  type UiRelationSourceMap,
} from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export { readPresentation, relationSources };
export type RelationPresentation = UiPresentation;
export type RelationDirection = UiRelationDirection;
export type RelationSourceMap = UiRelationSourceMap;

const translate = messages("view.object-page", { en, ru });
const EN_DICT: Readonly<Record<string, string>> = en;
export const t = translate;
export const pageLocales = { en: { title: en.object }, ru: { title: ru.object } };

const SYSTEM_KEY_ALIAS: Readonly<Record<string, string>> = {
  created_at: "createdAt",
  updated_at: "updatedAt",
  updated_by: "updatedBy",
};

type DisplayOwner = { readonly owner: string; readonly metadata?: { readonly locales?: Dictionaries } };

export function displayLabel(name: string, { owner, metadata }: DisplayOwner, fallback = name): string {
  const key = `field-${encodeURIComponent(name)}`;
  const label = metadata?.locales && messages(`entity.${owner}`, metadata.locales)(key);
  if (label && label !== key) return label;
  const sysKey = `field-${SYSTEM_KEY_ALIAS[name] ?? name}`;
  return Object.hasOwn(EN_DICT, sysKey) ? translate(sysKey) : fallback;
}

function lookup(source: UiPresentation, key: string): string | undefined {
  const label = messages(source.namespace, source.locales)(key);
  return label === key ? undefined : label;
}

interface RelationLabelOptions {
  readonly direction?: UiRelationDirection;
  readonly sources?: UiRelationSourceMap;
  readonly preset?: UiPresentation;
}

export function relationLabel(type: string, opts: RelationLabelOptions = {}): string {
  return resolveRelationLabel(type, lookup, opts);
}

export const recordTabs = () => [
  { id: "records", label: t("records-tab") },
  { id: "about", label: t("about-tab") },
];
