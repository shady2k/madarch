import type { FocusEvent, MouseEvent } from "react";
import type { ReactNode } from "./runtime.ts";
import type { UiBadgeVariant, UiButtonSize, UiButtonVariant, UiHtmlProps } from "./components.ts";
import type { UiFacet } from "./helpers.ts";

export type UiNavigationDepth = 0 | 1 | 2;

export interface UiNavigationProps extends UiHtmlProps {
  readonly label?: string;
  readonly text?: string;
  readonly children?: ReactNode;
  readonly icon?: string;
  readonly iconTone?: "default" | "muted";
  readonly href?: string;
  readonly active?: boolean;
  readonly current?: boolean;
  readonly empty?: boolean;
  readonly depth?: UiNavigationDepth;
  readonly count?: number | string;
  readonly total?: number;
  readonly countVariant?: UiBadgeVariant;
  readonly facet?: UiFacet;
  readonly pending?: string;
  readonly trailing?: ReactNode;
  readonly size?: UiButtonSize;
  readonly variant?: UiButtonVariant;
  readonly target?: string;
  readonly rel?: string;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly fit?: boolean;
  readonly onNavigate?: () => void;
  readonly onClick?: (event?: MouseEvent<HTMLElement>) => void;
  readonly onAuxClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly onMouseEnter?: (event: MouseEvent<HTMLElement>) => void;
  readonly onMouseLeave?: (event: MouseEvent<HTMLElement>) => void;
  readonly onFocus?: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur?: (event: FocusEvent<HTMLElement>) => void;
  readonly onKeyDown?: (event: { readonly key: string }) => void;
  readonly "data-settings-nav"?: string;
}

export interface UiNavigationHeadingProps extends UiHtmlProps {
  readonly label?: string;
  readonly children?: ReactNode;
  readonly action?: ReactNode;
  readonly level?: 2 | 3 | 4 | 5 | 6;
}

export interface UiProjectNavigationItem {
  readonly id: string;
  readonly label: string;
  readonly href?: string;
  readonly icon?: string;
  readonly iconTone?: "default" | "muted";
  readonly active?: boolean;
  readonly empty?: boolean;
  readonly depth?: UiNavigationDepth;
  readonly count?: number | string;
  readonly countVariant?: UiBadgeVariant;
  readonly facet?: UiFacet;
  readonly pending?: string;
  readonly section?: "top" | "bottom";
  readonly onNavigate?: () => void;
  readonly "data-testid"?: string;
}

export interface UiProjectNavigationGroup {
  readonly id?: string;
  readonly label?: string;
  readonly heading?: string;
  readonly items: readonly UiProjectNavigationItem[];
}

export interface UiProjectNavigationProps extends UiHtmlProps {
  readonly label?: string;
  readonly children?: ReactNode;
  readonly top?: ReactNode;
  readonly bottom?: ReactNode;
  readonly scrollClassName?: string;
  readonly items?: readonly UiProjectNavigationItem[];
  readonly groups?: readonly UiProjectNavigationGroup[];
  readonly route?: readonly string[];
  readonly activeId?: string;
  readonly onNavigate?: (item: UiProjectNavigationItem) => void;
}
