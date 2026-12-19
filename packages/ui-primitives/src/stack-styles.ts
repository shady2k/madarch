import type { HTMLAttributes } from "react";
import { gapClasses, paddingClasses, spaceClasses, type Space, type SpaceAround } from "./spacing.ts";
import { cn, flags } from "./utils.ts";

export const STACK_ALIGN = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  baseline: "items-baseline",
} as const;

export const STACK_JUSTIFY = {
  start: "justify-start",
  center: "justify-center",
  between: "justify-between",
  end: "justify-end",
} as const;

export const STACK_LAYOUT = { reading: "reading", navigation: "navigation", shell: "shell" } as const;

export const stackLayouts = {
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

export interface StackProps extends HTMLAttributes<HTMLDivElement> {
  readonly layout?: keyof typeof stackLayouts;
  readonly unstyled?: boolean;
  readonly row?: boolean;
  readonly grid?: boolean;
  readonly wrap?: boolean;
  readonly align?: keyof typeof STACK_ALIGN;
  readonly justify?: keyof typeof STACK_JUSTIFY;
  readonly gap?: Space;
  readonly gapX?: Space;
  readonly gapY?: Space;
  readonly space?: SpaceAround;
  readonly padding?: { readonly bottom?: Space };
  readonly shrinkable?: boolean;
  readonly full?: boolean;
  readonly fill?: boolean;
  readonly stickyBottom?: boolean;
  readonly anchor?: boolean;
  readonly separated?: boolean;
}

const STICKY_BOTTOM =
  "sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-page px-4 py-2 shadow-sm";

const STACK_ONLY_KEYS = new Set([
  "layout",
  "unstyled",
  "row",
  "grid",
  "wrap",
  "align",
  "justify",
  "gap",
  "gapX",
  "gapY",
  "space",
  "padding",
  "shrinkable",
  "full",
  "fill",
  "stickyBottom",
  "anchor",
  "separated",
  "className",
]);

export function omitStackProps(props: StackProps): HTMLAttributes<HTMLDivElement> {
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (!STACK_ONLY_KEYS.has(key)) rest[key] = value;
  }
  return rest as HTMLAttributes<HTMLDivElement>;
}

export function buildStackClass(p: StackProps): string {
  return cn(
    p.layout ? stackLayouts[p.layout] : undefined,
    p.align ? STACK_ALIGN[p.align] : undefined,
    p.justify ? STACK_JUSTIFY[p.justify] : undefined,
    flags([
      [p.row, "flex"],
      [p.grid, "grid"],
      [p.wrap, "flex-wrap"],
      [p.shrinkable, "min-w-0"],
      [p.full, "w-full"],
      [p.fill, "min-w-0 flex-1"],
      [p.stickyBottom, STICKY_BOTTOM],
      [p.anchor, "scroll-mt-4"],
      [p.separated, "mb-3 last:mb-0"],
    ]),
    gapClasses(p.gap, p.gapX, p.gapY),
    spaceClasses(p.space),
    paddingClasses(p.padding),
    p.className,
  );
}
