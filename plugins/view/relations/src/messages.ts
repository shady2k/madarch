import { messages, type Dictionaries } from "@madarch/contract-i18n";
import { record, schemaPresentation, type UiComponentContext } from "@madarch/contract-ui";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

type OpDesc = UiComponentContext["operations"][number];
export type RelationPresentation = { readonly namespace: string; readonly locales: Dictionaries };
export type RelationDirection = "forward" | "inverse";
export type RelationSourceMap = ReadonlyMap<string, RelationPresentation | undefined>;

export const t = messages("view.relations", { en, ru });

function translate(source: RelationPresentation | undefined, key: string, fallback: string): string {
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
  return translate(opts.sources?.get(key), key, translate(opts.preset, key, translate(schemaPresentation, key, type)));
}
