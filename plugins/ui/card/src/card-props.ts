import type { ReactNode } from "react";
import {
  hashHref,
  jsonObject,
  type UiBadgeVariant,
  type UiReactComponentProps,
  type JsonObject,
  type JsonValue,
} from "@madarch/contract-ui";

export interface CardBadgeItem {
  readonly label: string;
  readonly variant?: UiBadgeVariant;
  readonly href?: string;
}

export interface CardListItem {
  readonly label: string;
  readonly href?: string;
  readonly meta?: string;
  readonly description?: string;
  readonly badge?: string;
  readonly icon?: string;
}

export interface CardRowItem {
  readonly key: string;
  readonly content: ReactNode;
  readonly className?: string;
}

export type CardVariant = "map" | "reading" | "tile" | "soft" | "ruled";
const CARD_VARIANTS = new Set<CardVariant>(["map", "reading", "tile", "soft", "ruled"]);

export interface CardProps {
  readonly title?: string;
  readonly description?: string;
  readonly meta?: string;
  readonly badge?: string;
  readonly badges?: readonly CardBadgeItem[];
  readonly href?: string;
  readonly ordered?: boolean;
  readonly actions?: ReactNode;
  readonly items?: readonly CardListItem[];
  readonly rows?: readonly CardRowItem[];
  readonly emptyMessage?: string;
  readonly variant?: CardVariant;
  readonly className?: string;
  readonly element?: HTMLElement;
  readonly content?: ReactNode;
}

const str = (v: JsonValue | undefined): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const STR_KEYS = ["title", "description", "meta", "badge", "emptyMessage", "className"] as const;

function resolvePathHref(raw: JsonObject | undefined): string | undefined {
  const path = Array.isArray(raw?.path) ? raw.path.filter((p): p is string => typeof p === "string") : [];
  return path.length ? hashHref(...path) : str(raw?.href);
}

function parseBadge(raw: JsonValue | undefined): CardBadgeItem | undefined {
  if (typeof raw === "string" && raw.trim()) return { label: raw.trim() };
  const row = jsonObject(raw);
  const label = str(row?.label);
  if (!row || !label) return undefined;
  const href = resolvePathHref(row);
  const variant = str(row.variant) as UiBadgeVariant | undefined;
  return { label, ...(variant ? { variant } : {}), ...(href ? { href } : {}) };
}

function pickItemOptionals(row: JsonObject): Omit<CardListItem, "label"> {
  const href = resolvePathHref(row);
  const out: Record<string, string> = href ? { href } : {};
  for (const key of ["meta", "description", "badge", "icon"] as const) {
    const val = str(row[key]);
    if (val) out[key] = val;
  }
  return out;
}

function parseItem(raw: JsonValue | undefined): CardListItem | undefined {
  const row = jsonObject(raw);
  const label = str(row?.label);
  if (!row || !label) return undefined;
  return { label, ...pickItemOptionals(row) };
}

function parseRow(raw: JsonValue | undefined): CardRowItem | undefined {
  const row = jsonObject(raw);
  const key = str(row?.key);
  if (!row || !key || row.content === undefined) return undefined;
  const className = str(row.className);
  return { key, content: row.content as ReactNode, ...(className ? { className } : {}) };
}

function parseList<T>(
  raw: JsonValue | undefined,
  parse: (item: JsonValue | undefined) => T | undefined,
): readonly T[] | undefined {
  return Array.isArray(raw) ? raw.map(parse).filter((item): item is T => item !== undefined) : undefined;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDomElement(value: JsonValue | HTMLElement | undefined): value is HTMLElement {
  return (
    typeof value === "object" &&
    value !== null &&
    "nodeType" in value &&
    (value as { readonly nodeType: number }).nodeType === 1
  );
}

function readStrFields(
  props: JsonObject | undefined,
  data: JsonObject | undefined,
): Partial<Record<(typeof STR_KEYS)[number], string>> {
  const out: Partial<Record<(typeof STR_KEYS)[number], string>> = {};
  for (const key of STR_KEYS) {
    const val = str(props?.[key]) ?? str(data?.[key]);
    if (val) out[key] = val;
  }
  return out;
}

function assignOpt<K extends keyof CardProps>(target: Partial<CardProps>, key: K, val: CardProps[K]): void {
  if (val !== undefined) target[key] = val;
}

function pickVal(props: JsonObject, data: JsonObject, key: string): JsonValue | undefined {
  return props[key] ?? data[key];
}

function readRichFields(props: JsonObject, data: JsonObject): Omit<CardProps, (typeof STR_KEYS)[number]> {
  const out: Partial<CardProps> = {};
  const rawVariant = pickVal(props, data, "variant");
  const variant: CardVariant | undefined =
    typeof rawVariant === "string" && CARD_VARIANTS.has(rawVariant as CardVariant)
      ? (rawVariant as CardVariant)
      : undefined;
  assignOpt(out, "href", resolvePathHref(props) ?? resolvePathHref(data));
  assignOpt(out, "badges", parseList(pickVal(props, data, "badges"), parseBadge));
  assignOpt(out, "ordered", pickVal(props, data, "ordered") === true);
  assignOpt(out, "actions", props.actions as ReactNode | undefined);
  assignOpt(out, "items", parseList(pickVal(props, data, "items"), parseItem));
  assignOpt(out, "rows", parseList(props.rows, parseRow));
  assignOpt(out, "variant", variant);
  assignOpt(out, "element", isDomElement(props.element) ? props.element : undefined);
  assignOpt(out, "content", props.content as ReactNode | undefined);
  return out;
}

export function readCardProps(context: UiReactComponentProps["context"]): CardProps {
  const props = isJsonObject(context.props) ? context.props : {};
  const data = isJsonObject(context.data) ? context.data : {};
  return { ...readStrFields(props, data), ...readRichFields(props, data) };
}
