import type { ReactNode } from "./runtime.ts";
import type {
  JsonValue,
  ObjectRef,
  RowFieldMeta,
  RowsResult,
  ViewDensity,
  ViewDisplayMode,
  ViewSpec,
} from "@madarch/contract-object";

export type UiIntent =
  | { readonly kind: "open" | "select-view"; readonly ref: ObjectRef }
  | { readonly kind: "search"; readonly text: string }
  | { readonly kind: "page"; readonly offset: number }
  | { readonly kind: "load-more"; readonly cursor: string }
  | { readonly kind: "preview"; readonly settings: ViewSpec }
  | { readonly kind: "save-as"; readonly title: string; readonly settings: ViewSpec }
  | { readonly kind: "about" };

export type UiIntentKind = UiIntent["kind"];

export interface UiRowToggle {
  readonly checked: boolean;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onChange: (next: boolean) => void;
}

interface UiRowActionLabel {
  readonly id: string;
  readonly label: string;
  readonly ariaLabel?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly variant?: "outline" | "ghost" | "default";
}
export type UiRowAction = UiRowActionLabel &
  (
    | { readonly href: string; readonly onClick?: never }
    | { readonly href?: never; readonly onClick: (trigger: HTMLElement | null) => void }
  );

export interface UiCollectionRowControls {
  readonly toggle?: UiRowToggle;
  readonly actions?: readonly UiRowAction[];
  readonly href?: string;
  readonly activateOnRowClick?: boolean;
  readonly onOpen?: () => void;
  readonly subtitle?: import("react").ReactNode;
  readonly testId?: string;
}

/** Adapt a fully loaded page-local projection without inventing server pagination. */
export function staticCollection(
  source: ObjectRef,
  rows: RowsResult["rows"],
  fields: readonly { readonly key: string; readonly label: string }[],
  titleField = fields[0]?.key ?? "id",
): UiCollectionViewProps {
  const limit = Math.max(1, rows.length);
  return {
    data: { format: "row-set", version: "1.0.0", source, rows, total: rows.length, offset: 0, limit, titleField },
    fields: fields.map((field) => ({ ...field, format: "text", sortable: false })),
    state: { search: "", offset: 0, limit, busy: false },
    views: [],
    allowed: [],
    onIntent: () => {},
    hideChrome: true,
  };
}

export interface UiCollectionViewProps {
  /** Alternate row presentation: log entries or a compact field-heading list. */
  readonly presentation?: "log" | "fields";
  /** Field presentation: map each row field to a composed `ui.field-heading`. */
  readonly fieldHeading?: {
    readonly labelField: string;
    readonly keyField?: string;
    readonly typeField?: string;
    readonly rulesField?: string;
    readonly purposeField?: string;
    readonly hintField?: string;
    readonly copyField?: string;
    readonly testId?: string;
  };
  readonly data: RowsResult;
  readonly views: readonly { readonly ref: ObjectRef; readonly title: string; readonly isDefault?: boolean }[];
  readonly active?: ObjectRef;
  readonly fields: readonly RowFieldMeta[];
  readonly searchPlaceholder?: string;
  readonly state: { readonly search: string; readonly offset: number; readonly limit: number; readonly busy: boolean };
  readonly allowed: readonly UiIntent["kind"][];
  readonly onIntent: (event: UiIntent) => void;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
  readonly mobileColumns?: readonly string[];
  /** Optional mobile card layout: columns shown on the top row above the primary title. */
  readonly mobileHeaderColumns?: readonly string[];
  /** Optional mobile card layout: trailing columns shown on their own bottom row. */
  readonly mobileFooterColumns?: readonly string[];
  /** Optional mobile card layout: render secondary/middle columns as stacked labeled rows preserving `—`. */
  readonly mobileLabeledRows?: boolean;
  readonly columnWidths?: Readonly<Record<string, string>>;
  readonly filterPanel?: ReactNode;
  readonly statusIcons?: boolean;
  readonly showStatusLabels?: boolean;
  readonly columnsOnly?: boolean;
  readonly badgeColumns?: readonly string[];
  readonly statusVariants?: Readonly<Record<string, string>>;
  /** Table mode: insert a localized separator when the local calendar day changes. */
  readonly groupByDay?: string;
  /** Cursor mode: the caller supplies accumulated rows and the server's next cursor. */
  readonly pagination?: { readonly kind: "cursor"; readonly nextCursor?: string };
  readonly empty?: {
    readonly title: string;
    readonly description?: string;
    readonly action?: ReactNode | { readonly label: string; readonly href?: string; readonly onClick?: () => void };
    readonly reset?: () => void;
    readonly testId?: string;
  };
  /** Use a full-width summary list with metadata and actions alongside the title. */
  readonly summaryList?: boolean;
  readonly compact?: boolean;
  readonly viewActions?: ReactNode;
  readonly showSingleView?: boolean;
  readonly hideChrome?: boolean;
  /** Hide the view-description line under the view tabs. */
  readonly hideViewDescription?: boolean;
  /** Built-in live stream mode: `none` renders no controls, `live`/`paused` render the toggle. */
  readonly liveStream?: "none" | "live" | "paused";
  readonly "live-stream"?: "none" | "live" | "paused";
  /** Built-in new-events buffer bar visibility mode. */
  readonly liveBuffer?: "none" | "paused" | "scroll";
  readonly "live-buffer"?: "none" | "paused" | "scroll";
  readonly liveLabelLive?: string;
  readonly "live-label-live"?: string;
  readonly liveLabelPaused?: string;
  readonly "live-label-paused"?: string;
  readonly liveBufferCount?: number;
  readonly "live-buffer-count"?: number;
  readonly liveBufferMessage?: string;
  readonly "live-buffer-message"?: string;
  readonly liveBufferAction?: string;
  readonly "live-buffer-action"?: string;
  readonly onLiveModeChange?: (mode: "live" | "paused") => void;
  readonly onLiveFlush?: () => void;
}

export interface UiViewDescriptionProps {
  readonly title?: string;
  readonly settings?: ViewSpec;
  readonly columns?: readonly string[];
  readonly fields?: readonly RowFieldMeta[];
  readonly isDefault?: boolean;
  readonly canSetDefault?: boolean;
  readonly busy?: boolean;
  readonly onSetDefault?: () => void;
  readonly className?: string;
}

export interface UiViewSelectorProps {
  readonly views: readonly { readonly ref: ObjectRef; readonly title: string; readonly isDefault?: boolean }[];
  readonly active?: ObjectRef;
  readonly description?: UiViewDescriptionProps;
  readonly hideDefaultBadge?: boolean;
  readonly actions?: ReactNode;
  readonly showSingleView?: boolean;
  readonly canSave: boolean;
  readonly canAbout: boolean;
  readonly busy?: boolean;
  readonly onSelect: (ref: ObjectRef) => void;
  readonly onSaveAs: () => void;
  readonly onAbout: () => void;
}

export type UiViewToolPanel = "filters" | "sort" | "group" | "columns" | "view";

export interface UiViewToolsProps {
  readonly search: string;
  readonly searchPlaceholder?: string;
  readonly shownCount: number;
  readonly totalCount: number;
  readonly activePanel?: UiViewToolPanel | null;
  readonly hasFilters?: boolean;
  readonly hasSort?: boolean;
  readonly hasGroup?: boolean;
  readonly display?: ViewDisplayMode;
  readonly onDisplayChange?: (mode: ViewDisplayMode) => void;
  readonly actions?: ReactNode;
  readonly onSearch: (text: string) => void;
  readonly onTogglePanel: (panel: UiViewToolPanel) => void;
}

export interface UiViewOptionsProps {
  readonly display: ViewDisplayMode;
  readonly density: ViewDensity;
  readonly description?: UiViewDescriptionProps;
  readonly onDisplayChange: (mode: ViewDisplayMode) => void;
  readonly onDensityChange: (density: ViewDensity) => void;
}

export interface UiViewInspectorProps {
  readonly section?: "columns" | "view";
  readonly description?: UiViewDescriptionProps;
  readonly fields: readonly RowFieldMeta[];
  readonly visibleColumns: readonly string[];
  readonly display: ViewDisplayMode;
  readonly density: ViewDensity;
  readonly onChangeColumns: (columns: readonly string[]) => void;
  readonly onDisplayChange: (mode: ViewDisplayMode) => void;
  readonly onDensityChange: (density: ViewDensity) => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
}
