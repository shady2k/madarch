import { createElement, type ReactElement, type ReactNode } from "react";
import {
  cn,
  type UiReactComponentProps,
  type UiSpace,
  type UiSpaceAround,
  type UiTextProps,
} from "@madarch/contract-ui";

const SIZE_CLASS = { body: "text-body", small: "text-small", meta: "text-meta" } as const;

function toneClasses(raw: UiTextProps): Array<string | false | undefined> {
  const muted = raw.muted === true || raw.tone === "muted";
  return [
    muted && "text-muted",
    raw.tone === "secondary" && "text-secondary",
    raw.secondary && "text-small text-secondary",
  ];
}

function sizeClasses(raw: UiTextProps): Array<string | false | undefined> {
  return [
    raw.size === undefined ? undefined : SIZE_CLASS[raw.size],
    raw.small && "text-small",
    raw.block && "block",
    raw.mono && "font-mono",
  ];
}

function decorationClasses(raw: UiTextProps): Array<string | false | undefined> {
  return [
    raw.emphasis && "font-medium",
    raw.breakAll && "break-all",
    raw.breakWords && "break-words",
    raw.tabular && "tabular-nums",
  ];
}

function layoutClasses(raw: UiTextProps): Array<string | false | undefined> {
  return [raw.grow && "min-w-0 flex-1", raw.shrinkable && "min-w-0", raw.fixed && "shrink-0", raw.pushed && "ml-auto"];
}

type SpaceClasses = { readonly mt: string; readonly mb: string };

const SPACE_CLASSES: Record<UiSpace, SpaceClasses> = {
  0: { mt: "mt-0", mb: "mb-0" },
  0.5: { mt: "mt-0.5", mb: "mb-0.5" },
  1: { mt: "mt-1", mb: "mb-1" },
  1.5: { mt: "mt-1.5", mb: "mb-1.5" },
  2: { mt: "mt-2", mb: "mb-2" },
  3: { mt: "mt-3", mb: "mb-3" },
  4: { mt: "mt-4", mb: "mb-4" },
  5: { mt: "mt-5", mb: "mb-5" },
  6: { mt: "mt-6", mb: "mb-6" },
};

function spaceClass(value: UiSpace | undefined, key: keyof SpaceClasses): string | undefined {
  return value === undefined ? undefined : SPACE_CLASSES[value][key];
}

function spaceClasses(space: UiSpaceAround | undefined): Array<string | undefined> {
  return [spaceClass(space?.top, "mt"), spaceClass(space?.bottom, "mb")];
}

function textClassName(raw: UiTextProps): string {
  return cn(
    "ui-text",
    ...toneClasses(raw),
    ...sizeClasses(raw),
    ...decorationClasses(raw),
    ...layoutClasses(raw),
    ...spaceClasses(raw.space),
    raw.className,
  );
}

function domProps(raw: UiTextProps) {
  const {
    tone: _0,
    muted: _1,
    emphasis: _2,
    secondary: _3,
    small: _4,
    size: _5,
    block: _6,
    mono: _7,
    breakAll: _8,
    breakWords: _9,
    grow: _a,
    shrinkable: _b,
    fixed: _c,
    tabular: _d,
    pushed: _e,
    space: _f,
    className: _g,
    children: _h,
    ...rest
  } = raw;
  void [_0, _1, _2, _3, _4, _5, _6, _7, _8, _9, _a, _b, _c, _d, _e, _f, _g, _h];
  return rest;
}

export default function TextComponent({ context, props }: UiReactComponentProps<UiTextProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiTextProps;
  const classes = textClassName(raw);
  const rest = domProps(raw);
  return createElement("span", { ...rest, className: classes === "" ? undefined : classes }, raw.children as ReactNode);
}
