import { messages, type Dictionaries } from "@madarch/contract-i18n";
import { record, schemaPresentation, type UiComponentContext } from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

type OpDesc = UiComponentContext["operations"][number];
export type RelationPresentation = { readonly namespace: string; readonly locales: Dictionaries };
export type RelationDirection = "forward" | "inverse";
export type RelationSourceMap = ReadonlyMap<string, RelationPresentation | undefined>;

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

function lookup(source: RelationPresentation | undefined, key: string, fallback: string): string {
  if (!source) return fallback;
  const label = messages(source.namespace, source.locales)(key);
  return label === key ? fallback : label;
}

export function readPresentation(raw: unknown): RelationPresentation | undefined {
  const obj = record(raw);
  const locales = record(obj?.locales);
  if (typeof obj?.namespace !== "string" || !locales || !record(locales.en)) return undefined;
  return { namespace: obj.namespace, locales: locales as Dictionaries };
}

function addSources(source: RelationPresentation, out: Map<string, RelationPresentation | undefined>): void {
  for (const key of Object.keys(source.locales.en ?? {})) {
    if (!key.endsWith(":forward") && !key.endsWith(":inverse")) continue;
    if (!out.has(key)) out.set(key, source);
    else if (out.get(key)?.namespace !== source.namespace) out.set(key, undefined);
  }
}

export function relationSources(operations: readonly OpDesc[]): RelationSourceMap {
  const out = new Map<string, RelationPresentation | undefined>();
  for (const op of operations) {
    if (op.collection?.locales) addSources({ namespace: `entity.${op.owner}`, locales: op.collection.locales }, out);
  }
  return out;
}

interface RelationLabelOptions {
  readonly direction?: RelationDirection;
  readonly sources?: RelationSourceMap;
  readonly preset?: RelationPresentation;
}

export function relationLabel(type: string, opts: RelationLabelOptions = {}): string {
  const key = `rel-${encodeURIComponent(type)}:${opts.direction ?? "forward"}`;
  return lookup(opts.sources?.get(key), key, lookup(opts.preset, key, lookup(schemaPresentation, key, type)));
}

export const recordTabs = () => [
  { id: "records", label: t("records-tab") },
  { id: "about", label: t("about-tab") },
];
