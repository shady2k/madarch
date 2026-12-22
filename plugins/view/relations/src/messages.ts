import { messages } from "@madarch/contract-i18n";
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

export const t = messages("view.relations", { en, ru });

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
