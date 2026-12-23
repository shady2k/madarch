import type {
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
  | { readonly kind: "preview"; readonly settings: ViewSpec }
  | { readonly kind: "save-as"; readonly title: string; readonly settings: ViewSpec }
  | { readonly kind: "about" };

export type UiIntentKind = UiIntent["kind"];

export interface UiCollectionViewProps {
  readonly data: RowsResult;
  readonly views: readonly { readonly ref: ObjectRef; readonly title: string }[];
  readonly active?: ObjectRef;
  readonly fields: readonly RowFieldMeta[];
  readonly state: { readonly search: string; readonly offset: number; readonly limit: number; readonly busy: boolean };
  readonly allowed: readonly UiIntent["kind"][];
  readonly onIntent: (event: UiIntent) => void;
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
