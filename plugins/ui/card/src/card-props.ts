import type { ReactNode } from "react";
import { hashHref, record, type UiBadgeVariant, type UiReactComponentProps } from "@madarch/contract-ui";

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

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const STR_KEYS = ["title", "description", "meta", "badge", "emptyMessage", "className"] as const;

function resolvePathHref(raw: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const path = Array.isArray(raw?.path) ? raw.path.filter((p): p is string => typeof p === "string") : [];
  return path.length ? hashHref(...path) : str(raw?.href);
}

function parseBadge(raw: unknown): CardBadgeItem | undefined {
  if (typeof raw === "string" && raw.trim()) return { label: raw.trim() };
  const row = record(raw);
  const label = str(row?.label);
  if (!row || !label) return undefined;
  const href = resolvePathHref(row);
  const variant = str(row.variant) as UiBadgeVariant | undefined;
  return { label, ...(variant ? { variant } : {}), ...(href ? { href } : {}) };
}

function pickItemOptionals(row: Readonly<Record<string, unknown>>): Omit<CardListItem, "label"> {
  const href = resolvePathHref(row);
  const out: Record<string, string> = href ? { href } : {};
  for (const key of ["meta", "description", "badge", "icon"] as const) {
    const val = str(row[key]);
    if (val) out[key] = val;
  }
  return out;
}

function parseItem(raw: unknown): CardListItem | undefined {
  const row = record(raw);
  const label = str(row?.label);
  if (!row || !label) return undefined;
  return { label, ...pickItemOptionals(row) };
}

function parseRow(raw: unknown): CardRowItem | undefined {
  const row = record(raw);
  const key = str(row?.key);
  if (!row || !key || row.content === undefined) return undefined;
  const className = str(row.className);
  return { key, content: row.content as ReactNode, ...(className ? { className } : {}) };
}

function parseList<T>(raw: unknown, parse: (item: unknown) => T | undefined): readonly T[] | undefined {
  return Array.isArray(raw) ? raw.map(parse).filter((item): item is T => item !== undefined) : undefined;
}

function isDomElement(value: unknown): value is HTMLElement {
  return (
    typeof value === "object" &&
    value !== null &&
    "nodeType" in value &&
    (value as { nodeType: unknown }).nodeType === 1
  );
}

function readStrFields(
  props: Readonly<Record<string, unknown>> | undefined,
  data: Readonly<Record<string, unknown>> | undefined,
): Partial<Record<(typeof STR_KEYS)[number], string>> {
  const out: Partial<Record<(typeof STR_KEYS)[number], string>> = {};
  for (const key of STR_KEYS) {
    const val = str(props?.[key]) ?? str(data?.[key]);
    if (val) out[key] = val;
  }
  return out;
}

function assignOpt<K extends keyof CardProps>(target: Record<string, unknown>, key: K, val: CardProps[K]): void {
  if (val !== undefined) target[key] = val;
}

function pickVal(
  props: Readonly<Record<string, unknown>>,
  data: Readonly<Record<string, unknown>>,
  key: string,
): unknown {
  return props[key] ?? data[key];
}

function readRichFields(
  props: Readonly<Record<string, unknown>>,
  data: Readonly<Record<string, unknown>>,
): Omit<CardProps, (typeof STR_KEYS)[number]> {
  const out: Record<string, unknown> = {};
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
  const props = context.props ?? {};
  const data = record(context.data) ?? {};
  return { ...readStrFields(props, data), ...readRichFields(props, data) };
}
