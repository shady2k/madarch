import type { UiCollectionBinding, UiPageDefinition } from "./page.ts";

export type UiRef<T> = ((instance: T | null) => void) | { current: T | null } | null;

export type UiAriaBool = boolean | "true" | "false";

export interface UiHtmlProps {
  readonly id?: string;
  readonly className?: string;
  readonly title?: string;
  readonly role?: string;
  readonly tabIndex?: number;
  readonly hidden?: boolean;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
  readonly "aria-describedby"?: string;
  readonly "aria-hidden"?: UiAriaBool;
  readonly "aria-expanded"?: UiAriaBool;
  readonly "aria-pressed"?: UiAriaBool;
  readonly "aria-selected"?: UiAriaBool;
  readonly "aria-controls"?: string;
  readonly "aria-haspopup"?: boolean | "dialog" | "menu" | "listbox" | "tree" | "grid" | "true" | "false";
  readonly "aria-current"?: boolean | "page" | "step" | "location" | "date" | "time" | "true" | "false";
  readonly "aria-invalid"?: UiAriaBool | "grammar" | "spelling";
  readonly "aria-keyshortcuts"?: string;
  readonly "data-testid"?: string;
  readonly "data-state"?: string;
}

export type UiButtonVariant = "default" | "outline" | "ghost" | "link" | "nav";
export type UiButtonSize = "default" | "sm" | "content" | "icon" | "icon-sm";

export interface UiButtonProps extends UiHtmlProps {
  readonly variant?: UiButtonVariant;
  readonly size?: UiButtonSize;
  readonly type?: "button" | "submit" | "reset";
  readonly href?: string;
  readonly target?: string;
  readonly rel?: string;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly fit?: boolean;
  readonly children?: unknown;
  readonly onClick?: (event: unknown) => void;
  readonly onAuxClick?: (event: unknown) => void;
  readonly onMouseEnter?: (event: unknown) => void;
  readonly onMouseLeave?: (event: unknown) => void;
  readonly onFocus?: (event: unknown) => void;
  readonly onBlur?: (event: unknown) => void;
  readonly onKeyDown?: (event: { readonly key: string }) => void;
  readonly ref?: UiRef<HTMLButtonElement>;
}

export type UiBadgeVariant = "outline" | "solid" | "neutral" | "arch" | "code" | "proc" | "key" | "attention";

export interface UiBadgeProps extends UiHtmlProps {
  readonly variant?: UiBadgeVariant;
  readonly status?: boolean;
  readonly wrap?: boolean;
  readonly children?: unknown;
  readonly ref?: UiRef<HTMLSpanElement>;
}

export interface UiInputChangeEvent {
  readonly target: { readonly value: string };
  readonly currentTarget: { readonly value: string };
}

export type UiInputType = "text" | "search" | "email" | "password" | "number" | "url" | "tel";

export interface UiInputProps extends UiHtmlProps {
  readonly type?: UiInputType;
  readonly name?: string;
  readonly value?: string;
  readonly defaultValue?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly autoFocus?: boolean;
  readonly autoComplete?: string;
  readonly shellSearch?: boolean;
  readonly onChange?: (event: UiInputChangeEvent) => void;
  readonly onKeyDown?: (event: { readonly key: string; preventDefault: () => void }) => void;
  readonly onFocus?: (event: unknown) => void;
  readonly onBlur?: (event: unknown) => void;
  readonly ref?: UiRef<HTMLInputElement>;
}

export interface UiIconProps {
  readonly name: string;
  readonly size?: number;
  readonly className?: string;
  readonly label?: string;
  readonly decorative?: boolean;
  readonly "aria-hidden"?: UiAriaBool;
  readonly "data-testid"?: string;
}

export type UiSheetSide = "left" | "right";

export interface UiSheetProps {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly side?: UiSheetSide;
  readonly variant?: "nav" | "detail";
  readonly title?: string;
  readonly closeLabel?: string;
  readonly showCloseLabel?: boolean;
  readonly onCloseAutoFocus?: (event: Event) => void;
  readonly className?: string;
  readonly children?: unknown;
}

export interface UiShellLabels {
  readonly openNavigation?: string;
  readonly showSidebar?: string;
  readonly hideSidebar?: string;
  readonly documentNavigation?: string;
  readonly pages?: string;
  readonly navigation?: string;
  readonly mobileNavigation?: string;
  readonly closeNavigation?: string;
  readonly space?: string;
  readonly allSpaces?: string;
  readonly refresh?: string;
  readonly switchTheme?: string;
  readonly search?: string;
  readonly searchPlaceholder?: string;
}

export interface UiShellProps {
  readonly children?: unknown;
  readonly route?: readonly string[];
  readonly activePage?: { readonly pageId: string; readonly route: readonly string[]; readonly page: UiPageDefinition };
  readonly pageTitles?: Readonly<Record<string, string>>;
  readonly title?: string;
  readonly locale?: string;
  readonly buildSha?: string;
  readonly labels?: UiShellLabels;
}

export interface UiSearchProps {
  readonly query?: string;
  readonly placeholder?: string;
  readonly label?: string;
  readonly limit?: number;
  readonly collections?: Readonly<Record<string, UiCollectionBinding>>;
  readonly glossaryOperation?: string;
  readonly shellSearch?: boolean;
  readonly onNavigate?: () => void;
}

export interface UiSpaceSwitcherProps {
  readonly spaces?: readonly string[];
  readonly value?: string;
  readonly selected?: string;
  readonly onChange?: (space: string) => void;
  readonly label?: string;
  readonly allLabel?: string;
}

export interface UiSidebarProps {
  readonly selectedSpace?: string;
  readonly route?: readonly string[];
  readonly activePage?: UiShellProps["activePage"];
  readonly onNavigate?: () => void;
}

export interface UiPageHeaderProps extends UiHtmlProps {
  readonly title: string;
  readonly variant?: "default" | "entity";
  readonly badgePosition?: "above" | "inline";
  readonly titleControl?: unknown;
  readonly description?: string;
  readonly badge?: unknown;
  readonly breadcrumbs?: unknown;
  readonly actions?: unknown;
  readonly children?: unknown;
}
