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
  readonly onOpen?: () => void;
  readonly subtitle?: string;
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

export interface UiCollectionLogProps {
  readonly logEntries: readonly {
    readonly id: string;
    readonly at: string;
    readonly level: "debug" | "info" | "warn" | "error";
    readonly source: string;
    readonly message: string;
    readonly detail?: string;
  }[];
}

export interface UiCollectionViewProps {
  readonly data: RowsResult;
  readonly views: readonly { readonly ref: ObjectRef; readonly title: string }[];
  readonly active?: ObjectRef;
  readonly fields: readonly RowFieldMeta[];
  readonly state: { readonly search: string; readonly offset: number; readonly limit: number; readonly busy: boolean };
  readonly allowed: readonly UiIntent["kind"][];
  readonly onIntent: (event: UiIntent) => void;
  readonly rowControls?: (row: Readonly<Record<string, JsonValue>>) => UiCollectionRowControls | undefined;
  readonly mobileColumns?: readonly string[];
  readonly filterPanel?: unknown;
  readonly statusIcons?: boolean;
  readonly badgeColumns?: readonly string[];
  readonly statusVariants?: Readonly<Record<string, string>>;
  /** Table mode: insert a localized separator when the local calendar day changes. */
  readonly groupByDay?: string;
  /** Cursor mode: the caller supplies accumulated rows and the server's next cursor. */
  readonly pagination?: { readonly kind: "cursor"; readonly nextCursor?: string };
  readonly empty?: {
    readonly title: string;
    readonly description?: string;
    readonly reset?: () => void;
  };
  readonly compact?: boolean;
  readonly listPage?: boolean;
  readonly hideChrome?: boolean;
}

export interface UiViewSelectorProps {
  readonly views: readonly { readonly ref: ObjectRef; readonly title: string }[];
  readonly active?: ObjectRef;
  readonly canSave: boolean;
  readonly canAbout: boolean;
  readonly busy?: boolean;
  readonly onSelect: (ref: ObjectRef) => void;
  readonly onSaveAs: () => void;
  readonly onAbout: () => void;
}

export interface UiViewToolsProps {
  readonly search: string;
  readonly shownCount: number;
  readonly totalCount: number;
  readonly activePanel?: "filters" | "sort" | "columns" | "view" | null;
  readonly hideCommands?: boolean;
  readonly hasFilters?: boolean;
  readonly hasSort?: boolean;
  readonly onSearch: (text: string) => void;
  readonly onTogglePanel: (panel: "filters" | "sort" | "columns" | "view") => void;
}

export interface UiViewOptionsProps {
  readonly display: ViewDisplayMode;
  readonly density: ViewDensity;
  readonly onDisplayChange: (mode: ViewDisplayMode) => void;
  readonly onDensityChange: (density: ViewDensity) => void;
}

export interface UiViewInspectorProps {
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
