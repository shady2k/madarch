import type { ReactElement, UiRenderOptions } from "./runtime.ts";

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
  readonly "aria-checked"?: UiAriaBool;
  readonly "aria-busy"?: UiAriaBool;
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
export type UiButtonSize = "default" | "sm" | "lg" | "content" | "icon" | "icon-sm";

interface UiButtonCommonProps extends UiHtmlProps {
  readonly variant?: UiButtonVariant;
  readonly size?: UiButtonSize;
  readonly type?: "button" | "submit" | "reset";
  readonly target?: string;
  readonly rel?: string;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly fit?: boolean;
  readonly fullWidth?: boolean;
  readonly icon?: string;
  readonly iconTone?: "default" | "muted";
  readonly trailing?: unknown;
  readonly children?: unknown;
  readonly onClick?: (event: unknown) => void;
  readonly onAuxClick?: (event: unknown) => void;
  readonly onMouseEnter?: (event: unknown) => void;
  readonly onMouseLeave?: (event: unknown) => void;
  readonly onFocus?: (event: unknown) => void;
  readonly onBlur?: (event: unknown) => void;
  readonly onKeyDown?: (event: { readonly key: string }) => void;
}
export type UiButtonProps = UiButtonCommonProps &
  (
    | { readonly href: string; readonly ref?: UiRef<HTMLAnchorElement>; readonly copyValue?: never }
    | { readonly href?: undefined; readonly ref?: UiRef<HTMLButtonElement>; readonly copyValue?: string }
  );

export interface UiCopyKeyProps extends UiHtmlProps {
  readonly value: string;
  readonly full?: string;
  readonly label?: string;
  readonly iconOnly?: boolean;
  readonly testId?: string;
}

export interface UiDisclosureProps {
  readonly label: string;
  readonly defaultOpen?: boolean;
  readonly children?: unknown;
}

export interface UiSkeletonProps {
  readonly label: string;
}
export interface UiEventsProps {
  readonly embedded?: boolean;
  readonly limit?: number;
  readonly operation?: string;
}
export interface UiReadingContentProps {
  readonly format?: string;
  readonly source?: string;
  readonly compact?: boolean;
  readonly toc?: readonly { readonly id: string; readonly label: string }[];
  readonly onActivate?: UiRenderOptions["onActivate"];
}
export interface UiDiagramFrameProps {
  readonly title: string;
  readonly format: string;
  readonly source: string;
  readonly onActivate?: UiRenderOptions["onActivate"];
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
  readonly target: { readonly value: string; readonly checked?: boolean };
  readonly currentTarget: { readonly value: string };
}

export type UiInputType =
  | "text"
  | "search"
  | "email"
  | "password"
  | "number"
  | "url"
  | "tel"
  | "datetime-local"
  | "time"
  | "checkbox";

export interface UiInputProps extends UiHtmlProps {
  readonly type?: UiInputType;
  readonly size?: "default" | "lg";
  readonly name?: string;
  readonly value?: string;
  readonly defaultValue?: string;
  readonly checked?: boolean;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly autoFocus?: boolean;
  readonly autoComplete?: string;
  readonly min?: number;
  readonly max?: number;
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
export type UiSheetSide = "left";

export interface UiSheetProps {
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly side?: UiSheetSide;
  readonly title?: string;
  readonly closeLabel?: string;
  readonly className?: string;
  readonly children?: unknown;
}

export interface UiBreadcrumbItem {
  readonly label: string;
  readonly href?: string;
  readonly path?: readonly string[];
  readonly onSelect?: () => void;
}

export interface UiBreadcrumbProps {
  readonly items: readonly UiBreadcrumbItem[];
}

export interface UiDialogProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly closeLabel?: string;
  readonly trigger?: ReactElement;
  readonly children?: unknown;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onCloseAutoFocus?: (event: Event) => void;
  readonly className?: string;
  readonly showCloseLabel?: boolean;
  readonly size?: "default" | "wide" | "picker";
}

export interface UiPageHeaderProps extends UiHtmlProps {
  readonly title: string;
  readonly variant?: "default" | "entity" | "section";
  readonly badgePosition?: "above" | "inline";
  readonly hideTitle?: boolean;
  readonly compact?: boolean;
  readonly titleStyle?: "serif" | "sans";
  readonly titleControl?: unknown;
  readonly lead?: unknown;
  readonly description?: string;
  readonly badge?: unknown;
  readonly metadata?: unknown;
  readonly breadcrumbs?: unknown;
  readonly actions?: unknown;
  readonly children?: unknown;
}
