import { createElement, type ReactElement, type ReactNode } from "react";
import { cn, type UiReactComponentProps, type UiSpace, type UiStackProps } from "@madarch/contract-ui";

const LAYOUTS: Record<NonNullable<UiStackProps["layout"]>, string> = {
  page: "grid min-w-0 gap-4",
  metrics: "mt-3 grid max-w-[var(--prose)] grid-cols-1 gap-3 min-[701px]:grid-cols-2",
  filters: "grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4",
  pageContent: "transition-opacity",
  stalePageContent: "opacity-60 transition-opacity",
  fill: "grid min-w-0 gap-6 lg:grid-cols-[minmax(18rem,1fr)_minmax(0,2fr)]",
  graph: "max-h-[32rem] overflow-auto",
  catalogue: "grid min-w-0 items-start gap-6 wide:grid-cols-[minmax(0,1fr)_200px]",
  reading: "w-full",
  text: "grid gap-3",
  contents: "contents",
  navigation: "flex min-h-0 h-full w-full flex-col px-[14px] wide:px-[18px]",
  shell: "shell flex h-dvh flex-col overflow-hidden bg-chrome text-ink [font-family:var(--font-sans)] text-body",
};
const ALIGN = { start: "items-start", center: "items-center", end: "items-end", baseline: "items-baseline" } as const;
const JUSTIFY = {
  start: "justify-start",
  center: "justify-center",
  between: "justify-between",
  end: "justify-end",
} as const;

function edgeClass(value: UiSpace | undefined, prefix: string): string | undefined {
  return value === undefined ? undefined : `${prefix}-${String(value)}`;
}

function layoutClass(raw: UiStackProps): string {
  if (raw.unstyled) return "";
  if (raw.layout !== undefined) return LAYOUTS[raw.layout];
  if (raw.grid) return "grid";
  return cn("flex", raw.row ? "flex-row" : "flex-col", raw.wrap && "flex-wrap");
}

function spacingClasses(raw: UiStackProps): Array<string | undefined> {
  return [
    edgeClass(raw.gap, "gap"),
    edgeClass(raw.gapX, "gap-x"),
    edgeClass(raw.gapY, "gap-y"),
    edgeClass(raw.space?.top, "mt"),
    edgeClass(raw.space?.bottom, "mb"),
    edgeClass(raw.padding?.bottom, "pb"),
  ];
}

function sizingClasses(raw: UiStackProps): Array<string | false | undefined> {
  return [raw.shrinkable && "min-w-0", raw.full && "w-full", raw.fill && "min-w-0 flex-1"];
}

function stateClasses(raw: UiStackProps): Array<string | false | undefined> {
  return [
    raw.stickyBottom &&
      "sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-page px-4 py-2 shadow-sm",
    raw.anchor && "scroll-mt-4",
    raw.separated && "mb-3 last:mb-0",
  ];
}

function alignClass(raw: UiStackProps): string | undefined {
  return raw.align === undefined ? undefined : ALIGN[raw.align];
}

function justifyClass(raw: UiStackProps): string | undefined {
  return raw.justify === undefined ? undefined : JUSTIFY[raw.justify];
}

function stackClassName(raw: UiStackProps): string {
  return cn(
    "ui-stack",
    layoutClass(raw),
    ...spacingClasses(raw),
    ...sizingClasses(raw),
    ...stateClasses(raw),
    alignClass(raw),
    justifyClass(raw),
    raw.className,
  );
}

function domProps(raw: UiStackProps) {
  const {
    layout: _0,
    unstyled: _1,
    row: _2,
    grid: _3,
    wrap: _4,
    align: _5,
    justify: _6,
    gap: _7,
    gapX: _8,
    gapY: _9,
    space: _a,
    padding: _b,
    shrinkable: _c,
    full: _d,
    fill: _e,
    stickyBottom: _f,
    anchor: _g,
    separated: _h,
    className: _i,
    children: _j,
    ...rest
  } = raw;
  void [_0, _1, _2, _3, _4, _5, _6, _7, _8, _9, _a, _b, _c, _d, _e, _f, _g, _h, _i, _j];
  return rest;
}

export default function StackComponent({ context, props }: UiReactComponentProps<UiStackProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiStackProps;
  const children = raw.children as ReactNode;
  const rest = domProps(raw);
  if (raw.unstyled) return createElement("div", rest, children);
  const classes = stackClassName(raw);
  return createElement("div", { ...rest, className: classes === "" ? undefined : classes }, children);
}
