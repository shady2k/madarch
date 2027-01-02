import type { ReactNode } from "./runtime.ts";

/** Table cells supplied by UI Kit composites that render interactive content. */
export interface UiTableLayout {
  readonly responsive?: "scroll";
  readonly columns: readonly {
    readonly id: string;
    readonly label: string;
    readonly widthClass?: string;
    readonly cellClass?: string;
    readonly hideOnMobile?: boolean;
  }[];
  readonly rows: readonly {
    readonly id: string;
    readonly testId?: string;
    readonly cells: Readonly<Record<string, ReactNode>>;
  }[];
}

export interface UiTableLayoutProps {
  readonly layout?: UiTableLayout;
}
