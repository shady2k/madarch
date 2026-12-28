import { Children, createElement, type ReactElement, type ReactNode } from "react";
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
  steps: "ui-stack-steps",
  stepCards: "m-0 flex list-none flex-col gap-3 p-0 min-[760px]:flex-row",
  shell: "shell flex h-dvh flex-col overflow-hidden bg-chrome text-ink [font-family:var(--font-sans)] text-body",
};
const ALIGN = { start: "items-start", center: "items-center", end: "items-end", baseline: "items-baseline" } as const;
const JUSTIFY = {
  start: "justify-start",
  center: "justify-center",
  between: "justify-between",
  end: "justify-end",
} as const;

type SpaceClasses = {
  readonly g: string;
  readonly gx: string;
  readonly gy: string;
  readonly mt: string;
  readonly mb: string;
  readonly pb: string;
};

const SPACE_CLASSES: Record<UiSpace, SpaceClasses> = {
  0: { g: "gap-0", gx: "gap-x-0", gy: "gap-y-0", mt: "mt-0", mb: "mb-0", pb: "pb-0" },
  0.5: { g: "gap-0.5", gx: "gap-x-0.5", gy: "gap-y-0.5", mt: "mt-0.5", mb: "mb-0.5", pb: "pb-0.5" },
  1: { g: "gap-1", gx: "gap-x-1", gy: "gap-y-1", mt: "mt-1", mb: "mb-1", pb: "pb-1" },
  1.5: { g: "gap-1.5", gx: "gap-x-1.5", gy: "gap-y-1.5", mt: "mt-1.5", mb: "mb-1.5", pb: "pb-1.5" },
  2: { g: "gap-2", gx: "gap-x-2", gy: "gap-y-2", mt: "mt-2", mb: "mb-2", pb: "pb-2" },
  3: { g: "gap-3", gx: "gap-x-3", gy: "gap-y-3", mt: "mt-3", mb: "mb-3", pb: "pb-3" },
  4: { g: "gap-4", gx: "gap-x-4", gy: "gap-y-4", mt: "mt-4", mb: "mb-4", pb: "pb-4" },
  5: { g: "gap-5", gx: "gap-x-5", gy: "gap-y-5", mt: "mt-5", mb: "mb-5", pb: "pb-5" },
  6: { g: "gap-6", gx: "gap-x-6", gy: "gap-y-6", mt: "mt-6", mb: "mb-6", pb: "pb-6" },
};

function spaceClass(value: UiSpace | undefined, key: keyof SpaceClasses): string | undefined {
  return value === undefined ? undefined : SPACE_CLASSES[value][key];
}

function layoutClass(raw: UiStackProps): string {
  if (raw.unstyled) return "";
  if (raw.layout !== undefined) return LAYOUTS[raw.layout];
  if (raw.grid) return "grid";
  return cn("flex", raw.row ? "flex-row" : "flex-col", raw.wrap && "flex-wrap");
}

function spacingClasses(raw: UiStackProps): Array<string | undefined> {
  return [
    spaceClass(raw.gap, "g"),
    spaceClass(raw.gapX, "gx"),
    spaceClass(raw.gapY, "gy"),
    spaceClass(raw.space?.top, "mt"),
    spaceClass(raw.space?.bottom, "mb"),
    spaceClass(raw.padding?.bottom, "pb"),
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

function stepItem(child: ReactNode, index: number): ReactElement {
  return (
    <li key={index} className="ui-stack-step">
      <span className="ui-stack-step-number" aria-hidden="true">
        {String(index + 1).padStart(2, "0")}
      </span>
      <div className="ui-stack-step-content">{child}</div>
    </li>
  );
}

function stepCardItem(child: ReactNode, index: number): ReactElement {
  return (
    <li key={index} className="min-w-0 flex-1">
      {child}
    </li>
  );
}

function renderOrdered(
  raw: UiStackProps,
  rest: ReturnType<typeof domProps>,
  classes: string,
  children: ReactNode,
): ReactElement | undefined {
  if (raw.layout !== "steps" && raw.layout !== "stepCards") return undefined;
  const wrapItem = raw.layout === "steps" ? stepItem : stepCardItem;
  return createElement(
    "ol",
    { ...rest, className: classes === "" ? undefined : classes },
    Children.toArray(children).map(wrapItem),
  );
}

export default function StackComponent({ context, props }: UiReactComponentProps<UiStackProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiStackProps;
  const children = raw.children as ReactNode;
  const rest = domProps(raw);
  if (raw.unstyled) return createElement("div", rest, children);
  const classes = stackClassName(raw);
  const ordered = renderOrdered(raw, rest, classes, children);
  if (ordered) return ordered;
  return createElement("div", { ...rest, className: classes === "" ? undefined : classes }, children);
}
