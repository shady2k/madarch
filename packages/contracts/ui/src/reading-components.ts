import type { ReactNode } from "./runtime.ts";
import type { JsonValue, ObjectRef } from "@madarch/contract-object";
import type { UiCollectionViewProps } from "./collection-view.ts";
import type { UiHtmlProps, UiReadingContentProps } from "./components.ts";

export interface UiReadingRouteItem {
  readonly id?: string;
  readonly label?: string;
  readonly title?: string;
  readonly kind?: string;
  readonly context?: string;
  readonly description?: string;
  readonly href?: string;
  readonly active?: boolean;
  readonly current?: boolean;
  readonly onSelect?: () => void;
}

export interface UiReadingRouteProps extends UiHtmlProps {
  readonly items?: readonly UiReadingRouteItem[];
  readonly routes?: readonly UiReadingRouteItem[];
  readonly item?: UiReadingRouteItem;
  readonly label?: string;
  readonly kind?: string;
  readonly context?: string;
  readonly description?: string;
  readonly href?: string;
  readonly active?: boolean;
  readonly current?: boolean;
  readonly onSelect?: () => void;
  readonly testId?: string;
}

export interface UiReadingTocItem {
  readonly id: string;
  readonly label: string;
}

export interface UiReadingRecord {
  readonly id: string;
  readonly title?: string;
  readonly label?: string;
  readonly context?: string;
  readonly href?: string;
  readonly source?: string;
  readonly format?: string;
  readonly toc?: readonly UiReadingTocItem[];
  readonly content?: ReactNode;
}

export interface UiReadingPageProps extends UiHtmlProps {
  readonly title?: string;
  readonly name?: string;
  readonly route?: readonly UiReadingRouteItem[];
  readonly routes?: readonly UiReadingRouteItem[];
  readonly source?: string;
  readonly format?: string;
  readonly toc?: readonly UiReadingTocItem[];
  readonly compact?: boolean;
  readonly onActivate?: UiReadingContentProps["onActivate"];
  readonly records?: readonly UiReadingRecord[];
  readonly openRecordId?: string;
  readonly defaultOpenRecordId?: string;
  readonly onOpenRecordChange?: (id: string | undefined) => void;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export type UiReadingWorkspaceTab = "pages" | "search" | "history";

export interface UiReadingWorkspacePage {
  readonly id: string;
  readonly title: string;
  readonly context?: string;
  readonly route?: readonly UiReadingRouteItem[];
  readonly source?: string;
  readonly format?: string;
  readonly toc?: readonly UiReadingTocItem[];
  readonly records?: readonly UiReadingRecord[];
  readonly content?: ReactNode;
  readonly details?: ReactNode;
}

export interface UiReadingHistoryItem {
  readonly id: string;
  readonly title: string;
  readonly context?: string;
  readonly pageId?: string;
  readonly href?: string;
}

export interface UiReadingWorkspaceLabels {
  readonly pages?: string;
  readonly search?: string;
  readonly history?: string;
  readonly details?: string;
  readonly searchPlaceholder?: string;
  readonly emptyPages?: string;
  readonly emptySearch?: string;
  readonly emptyHistory?: string;
  readonly pageLabel?: string;
  readonly contextLabel?: string;
  readonly recordsLabel?: string;
}

export interface UiReadingWorkspaceProps extends UiHtmlProps {
  readonly pages?: readonly UiReadingWorkspacePage[];
  readonly activePageId?: string;
  readonly defaultPageId?: string;
  readonly defaultTab?: UiReadingWorkspaceTab;
  readonly onTabChange?: (tab: UiReadingWorkspaceTab) => void;
  readonly onPageOpen?: (page: UiReadingWorkspacePage) => void;
  readonly onPageChange?: (id: string) => void;
  readonly history?: readonly UiReadingHistoryItem[];
  readonly details?: ReactNode;
  readonly detailsTitle?: string;
  readonly searchPlaceholder?: string;
  readonly labels?: UiReadingWorkspaceLabels;
  readonly testId?: string;
}

export interface UiCollectionProjectionField {
  readonly key: string;
  readonly label: string;
}

export interface UiCollectionProjectionItem {
  readonly id?: string;
  readonly label: string;
  readonly href?: string;
  readonly description?: string;
  readonly values?: Readonly<Record<string, JsonValue>>;
}

export interface UiCollectionProjectionProps extends UiHtmlProps {
  readonly title?: string;
  readonly source: ObjectRef;
  readonly items?: readonly UiCollectionProjectionItem[];
  readonly rows?: readonly UiCollectionProjectionItem[];
  readonly fields?: readonly UiCollectionProjectionField[];
  readonly routes?: Readonly<Record<string, string>>;
  readonly onSelect?: (item: UiCollectionProjectionItem) => void;
  readonly empty?: UiCollectionViewProps["empty"];
  readonly testId?: string;
}
