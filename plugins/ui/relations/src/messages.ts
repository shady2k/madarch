import { lookupLabel, messages, missingLabel } from "@madarch/contract-i18n";
import {
  readPresentation,
  relationSources,
  resolveRelationLabel,
  type UiComponentContext,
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
export type RelationsBindings = NonNullable<NonNullable<UiComponentContext["props"]>["relations"]>;

export const t = messages("ui.relations", { en, ru });

function lookup(source: UiPresentation, key: string): string | undefined {
  return lookupLabel(source.namespace, source.locales, key);
}

interface RelationLabelOptions {
  readonly direction?: UiRelationDirection;
  readonly endpoints?: readonly [string, string];
  readonly sources?: UiRelationSourceMap;
  readonly preset?: UiPresentation | undefined;
}

function relationLabel(type: string, opts: RelationLabelOptions = {}): string {
  return resolveRelationLabel(type, lookup, { ...opts, missing: missingLabel });
}

export function edgeLabel(type: string, opts: RelationLabelOptions & { owner?: string }, related?: string): string {
  const { owner, direction } = opts;
  if (!owner || !related) return relationLabel(type, opts);
  const endpoints = direction === "inverse" ? ([related, owner] as const) : ([owner, related] as const);
  return relationLabel(type, { ...opts, endpoints });
}
