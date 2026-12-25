import { createElement, type ReactElement, type ReactNode } from "react";
import { cn, type UiReactComponentProps, type UiTypographyProps, type UiTypographyVariant } from "@madarch/contract-ui";

const TAGS = {
  "page-title": "h1",
  "page-heading": "div",
  "page-headline": "div",
  "section-title": "h2",
  "small-title": "h3",
  paragraph: "p",
  metadata: "span",
  body: "p",
} as const;

const VARIANT_CLASS = {
  "page-title": "m-0 text-title [font-family:var(--font-serif)]",
  "page-heading": "page-heading flex min-w-0 flex-col gap-1",
  "page-headline": "page-headline",
  "section-title": "m-0 text-h2 [font-family:var(--font-serif)]",
  "small-title": "m-0 text-h3 font-medium [font-family:var(--font-serif)]",
  paragraph: "m-0 text-body",
  metadata: "text-meta text-muted",
  body: "m-0 text-body",
} as const;

function variantKey(variant: UiTypographyVariant | undefined): UiTypographyVariant {
  return variant !== undefined && variant in TAGS ? variant : "body";
}

function visualClasses(raw: UiTypographyProps): Array<string | false | undefined> {
  return [
    raw.small && "text-small",
    raw.narrow && "min-w-0",
    raw.capitalize && "first-letter:uppercase",
    raw.emphasis && "font-medium",
  ];
}

function toneClasses(raw: UiTypographyProps): Array<string | false | undefined> {
  return [
    raw.tone === "secondary" && "text-secondary",
    raw.tone === "muted" && "text-muted",
    raw.wrap === "anywhere" && "wrap-anywhere",
  ];
}

function typographyClassName(raw: UiTypographyProps, key: UiTypographyVariant): string {
  return cn("ui-typography", VARIANT_CLASS[key], ...visualClasses(raw), ...toneClasses(raw), raw.className);
}

function domProps(raw: UiTypographyProps) {
  const {
    variant: _0,
    tone: _1,
    small: _2,
    narrow: _3,
    capitalize: _4,
    emphasis: _5,
    wrap: _6,
    path: _7,
    className: _8,
    children: _9,
    ...rest
  } = raw;
  void [_0, _1, _2, _3, _4, _5, _6, _7, _8, _9];
  return rest;
}

export default function TypographyComponent({
  context,
  props,
}: UiReactComponentProps<UiTypographyProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiTypographyProps;
  const key = variantKey(raw.variant);
  const rest = domProps(raw);
  const path =
    raw.path === undefined
      ? null
      : createElement(
          "span",
          { className: "ui-typography-path text-meta text-muted", "data-testid": "page-path" },
          raw.path,
        );
  return createElement(
    TAGS[key],
    { ...rest, className: typographyClassName(raw, key) },
    raw.children as ReactNode,
    path,
  );
}
