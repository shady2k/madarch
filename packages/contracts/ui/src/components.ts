import type { FocusEvent, MouseEvent } from "react";
import type { ReactNode } from "./runtime.ts";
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
  readonly "aria-required"?: UiAriaBool;
  readonly "aria-keyshortcuts"?: string;
  readonly "data-testid"?: string;
  readonly "data-state"?: string;
}

export type UiButtonVariant = "default" | "outline" | "ghost" | "link" | "nav";
export type UiButtonSize = "default" | "sm" | "lg" | "field" | "content" | "icon" | "icon-sm";

interface UiButtonCommonProps extends UiHtmlProps {
  readonly variant?: UiButtonVariant;
  readonly size?: UiButtonSize;
  readonly underline?: "always" | "hover" | "none";
  readonly type?: "button" | "submit" | "reset";
  readonly target?: string;
  readonly rel?: string;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly fit?: boolean;
  readonly fullWidth?: boolean;
  readonly selectable?: boolean;
  readonly icon?: string;
  readonly iconTone?: "default" | "muted";
  readonly trailing?: ReactNode;
  readonly children?: ReactNode;
  readonly onClick?: (event?: MouseEvent<HTMLElement>) => void;
  readonly onAuxClick?: (event: MouseEvent<HTMLElement>) => void;
  readonly onMouseEnter?: (event: MouseEvent<HTMLElement>) => void;
  readonly onMouseLeave?: (event: MouseEvent<HTMLElement>) => void;
  readonly onFocus?: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur?: (event: FocusEvent<HTMLElement>) => void;
  readonly onKeyDown?: (event: { readonly key: string }) => void;
}
export type UiButtonProps = UiButtonCommonProps &
  (
    | { readonly href: string; readonly ref?: UiRef<HTMLAnchorElement>; readonly copyValue?: never }
    | { readonly href?: undefined; readonly ref?: UiRef<HTMLButtonElement>; readonly copyValue?: string }
  );

export interface UiDefinitionListItem {
  readonly id: string;
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly mono?: boolean;
  readonly align?: "start" | "center";
}

export interface UiDefinitionListProps extends UiHtmlProps {
  readonly items: readonly UiDefinitionListItem[];
  readonly variant?: "default" | "compact" | "rows" | "ruled";
}

export interface UiCopyKeyProps extends UiHtmlProps {
  readonly value: string;
  readonly full?: string;
  readonly label?: string;
  readonly iconOnly?: boolean;
  readonly testId?: string;
}

export interface UiFieldHeadingProps extends UiHtmlProps {
  readonly label: string;
  readonly name?: string;
  readonly field?: string;
  readonly fieldKey?: string;
  readonly keyName?: string;
  readonly type?: string;
  readonly fieldType?: string;
  readonly kind?: string;
  readonly keyValue?: string;
  readonly copyValue?: string;
  readonly copyLabel?: string;
  readonly required?: boolean;
  readonly technical?: boolean;
  readonly testId?: string;
}

export interface UiRecordTrailProps extends UiHtmlProps {
  readonly items?: readonly (UiBreadcrumbItem | string)[];
  readonly crumbs?: readonly (UiBreadcrumbItem | string)[];
  readonly trail?: readonly (UiBreadcrumbItem | string)[];
  readonly testId?: string;
}

export interface UiCriteriaItem {
  readonly id?: string;
  readonly label?: string;
  readonly text?: string;
  readonly content?: string;
}

export interface UiCriteriaListProps extends UiHtmlProps {
  readonly items?: readonly (string | UiCriteriaItem)[];
  readonly criteria?: readonly (string | UiCriteriaItem)[];
  readonly empty?: ReactNode;
  readonly testId?: string;
}

export interface UiTypeAuthoringSource {
  readonly id?: string;
  readonly title: string;
  readonly href?: string;
  readonly description?: string;
  readonly note?: string;
}

export interface UiTypeAuthoringGuideProps extends UiHtmlProps {
  readonly avoid?: readonly string[];
  readonly example?: string;
  readonly schema?: unknown;
  readonly sources?: readonly UiTypeAuthoringSource[];
  readonly avoidTitle?: string;
  readonly exampleTitle?: string;
  readonly sourcesTitle?: string;
  readonly testId?: string;
  readonly sourcesTestId?: string;
}

export interface UiRelationRailItem {
  readonly key: string;
  readonly predicate: string;
  readonly targetLabel: string;
  readonly targetHref?: string;
  readonly direction: "forward" | "inverse";
  readonly roleLabels?: readonly string[];
}

export interface UiRelationRailGroup {
  readonly id: string;
  readonly title: string;
  readonly items: readonly UiRelationRailItem[];
  readonly empty?: string;
  readonly note?: string;
}

export interface UiRelationRailProps extends UiHtmlProps {
  readonly title?: string;
  readonly groups: readonly UiRelationRailGroup[];
  readonly defaultExpanded?: boolean;
  readonly expandLabel?: string;
  readonly collapseLabel?: string;
  readonly testId?: string;
}

export interface UiReadingLayoutProps extends UiHtmlProps {
  readonly heading?: ReactNode;
  readonly lead?: ReactNode;
  readonly main: ReactNode;
  readonly aside?: ReactNode;
  readonly after?: ReactNode;
  readonly testId?: string;
}

export interface UiRecordHeaderProps extends UiHtmlProps {
  readonly title: string;
  readonly variant?: "default" | "entity" | "section";
  readonly titleStyle?: "sans";
  readonly hideTitle?: boolean;
  readonly compact?: boolean;
  readonly badgePosition?: "above" | "inline";
  readonly titleControl?: ReactNode;
  readonly titleControlBefore?: boolean;
  readonly lead?: ReactNode;
  readonly description?: string;
  readonly badge?: ReactNode;
  readonly metadata?: ReactNode;
  readonly actions?: ReactNode;
  readonly breadcrumbs?: ReactNode;
  readonly trail?: readonly (UiBreadcrumbItem | string)[];
  readonly crumbs?: readonly (UiBreadcrumbItem | string)[];
  readonly criteria?: ReactNode | readonly (string | UiCriteriaItem)[];
  readonly criteriaItems?: readonly (string | UiCriteriaItem)[];
  readonly criteriaLabel?: string;
  readonly testId?: string;
}

export interface UiRecordSummaryItem {
  readonly id: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly type?: string;
  readonly field?: string;
  readonly fieldKey?: string;
  readonly keyName?: string;
  readonly keyValue?: string;
  readonly copyValue?: string;
  readonly mono?: boolean;
  readonly technical?: boolean;
}

export interface UiRecordSummaryProps extends UiHtmlProps {
  readonly title?: string;
  readonly items?: readonly UiRecordSummaryItem[];
  readonly properties?: readonly UiRecordSummaryItem[];
  readonly technicalItems?: readonly UiRecordSummaryItem[];
  readonly technicalLabel?: string;
  readonly technicalDefaultOpen?: boolean;
  readonly variant?: "default" | "compact" | "rows";
  readonly empty?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiActionBindingProps extends UiHtmlProps {
  readonly command?: string;
  readonly operation?: string;
  readonly input?: Readonly<
    Record<
      string,
      | string
      | number
      | boolean
      | null
      | undefined
      | readonly string[]
      | Readonly<Record<string, string | number | boolean | null>>
    >
  >;
  readonly available?: boolean;
  readonly show?: boolean;
  readonly label?: ReactNode;
  readonly children?: ReactNode;
  readonly href?: string;
  readonly target?: string;
  readonly rel?: string;
  readonly type?: "button" | "submit" | "reset";
  readonly variant?: UiButtonVariant;
  readonly size?: UiButtonSize;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  readonly fit?: boolean;
  readonly fullWidth?: boolean;
  readonly icon?: string;
  readonly iconTone?: "default" | "muted";
  readonly trailing?: ReactNode;
  readonly onClick?: (event?: MouseEvent<HTMLElement>) => void;
  readonly testId?: string;
}

export interface UiDisclosureProps {
  readonly appearance?: "card" | "plain";
  readonly label: string;
  readonly defaultOpen?: boolean;
  readonly collapsible?: boolean;
  readonly children?: ReactNode;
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
  readonly activeFragmentId?: string;
  readonly children?: ReactNode;
}
export interface UiDiagramRelationGroupTarget {
  readonly id: string;
  readonly label: string;
  readonly href?: string;
}

export interface UiDiagramRelationGroup {
  readonly id: string;
  readonly origin: string;
  readonly relation: string;
  readonly heading: string;
  readonly direction: "outgoing" | "inverse";
  readonly targets: readonly UiDiagramRelationGroupTarget[];
}

export interface UiDiagramFrameProps {
  readonly hideTitle?: boolean;
  readonly title: string;
  readonly format: string;
  readonly source: string;
  readonly onActivate?: UiRenderOptions["onActivate"];
  readonly engines?: readonly {
    readonly id: string;
    readonly label: string;
    readonly format: string;
    readonly source: string;
    readonly viewportSource?: string;
    readonly disabled?: boolean;
    readonly notice?: string;
    readonly relationGroups?: readonly UiDiagramRelationGroup[];
    readonly replaceViewport?: boolean;
  }[];
  readonly defaultEngine?: string;
  readonly activeEngine?: string;
  readonly onEngineChange?: (engineId: string) => void;
  readonly defaultMode?: "diagram" | "code";
  readonly defaultZoom?: "fit" | "actual";
  readonly mode?: "diagram" | "code";
  readonly onModeChange?: (mode: "diagram" | "code") => void;
  readonly error?: string;
  readonly onRetry?: () => void;
}

export type UiBadgeVariant = "outline" | "solid" | "neutral" | "arch" | "code" | "proc" | "key" | "attention";

export interface UiBadgeProps extends UiHtmlProps {
  readonly variant?: UiBadgeVariant;
  readonly status?: boolean;
  readonly wrap?: boolean;
  readonly children?: ReactNode;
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
  readonly required?: boolean;
  readonly autoFocus?: boolean;
  readonly autoComplete?: string;
  readonly min?: number;
  readonly max?: number;
  readonly shellSearch?: boolean;
  readonly onChange?: (event: UiInputChangeEvent) => void;
  readonly onKeyDown?: (event: { readonly key: string; preventDefault: () => void }) => void;
  readonly onFocus?: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur?: (event: FocusEvent<HTMLElement>) => void;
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
  readonly children?: ReactNode;
}

export interface UiBreadcrumbItem {
  readonly label: string;
  readonly icon?: string;
  readonly href?: string;
  readonly path?: readonly string[];
  readonly onSelect?: () => void;
}

export interface UiBreadcrumbProps {
  readonly items: readonly UiBreadcrumbItem[];
  readonly linkLast?: boolean;
}

export interface UiDialogProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly closeLabel?: string;
  readonly trigger?: ReactElement;
  readonly children?: ReactNode;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onCloseAutoFocus?: (event: Event) => void;
  readonly className?: string;
  readonly showCloseLabel?: boolean;
  readonly size?: "default" | "wide" | "full" | "picker" | "fullscreen";
  readonly hideHeader?: boolean;
  readonly overlayClassName?: string;
}

export interface UiPageHeaderProps extends UiHtmlProps {
  readonly title: string;
  readonly variant?: "default" | "entity" | "section";
  readonly badgePosition?: "above" | "inline";
  readonly hideTitle?: boolean;
  readonly compact?: boolean;
  readonly titleStyle?: "sans";
  readonly inlineActions?: boolean;
  readonly actionsFirstOnMobile?: boolean;
  readonly titleControl?: ReactNode;
  readonly titleControlBefore?: boolean;
  readonly lead?: ReactNode;
  readonly description?: string;
  readonly badge?: ReactNode;
  readonly metadata?: ReactNode;
  readonly breadcrumbs?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}
