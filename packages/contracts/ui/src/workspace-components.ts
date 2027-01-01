import type { ReactNode } from "./runtime.ts";
import type { UiHtmlProps } from "./components.ts";
import type { UiCollectionViewProps } from "./collection-view.ts";

export interface UiProgressMetric {
  readonly id?: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly hint?: string;
}

export interface UiProgressValue {
  readonly value: number;
  readonly max: number;
  readonly label?: string;
}

export interface UiProgressSummaryProps extends UiHtmlProps {
  readonly title: string;
  readonly description?: string;
  readonly value?: ReactNode;
  readonly valueLabel?: string;
  readonly status?: string;
  readonly metrics?: readonly UiProgressMetric[];
  readonly progress?: UiProgressValue;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export type UiProgressSegmentTone = "neutral" | "positive" | "accent" | "warning" | "danger";

export interface UiProgressSegment {
  readonly id?: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly hint?: string;
  readonly tone?: UiProgressSegmentTone;
}

export interface UiProgressLink {
  readonly id?: string;
  readonly label: string;
  readonly href?: string;
  readonly onSelect?: () => void;
}

export interface UiProgressBreakdownProps extends UiHtmlProps {
  readonly title?: string;
  readonly description?: string;
  readonly segments: readonly UiProgressSegment[];
  readonly links?: readonly UiProgressLink[];
  readonly totalLabel?: string;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiStageItem {
  readonly id?: string;
  readonly label: string;
  readonly meta?: string;
  readonly count?: string | number;
  readonly active?: boolean;
  readonly done?: boolean;
  readonly disabled?: boolean;
  readonly progress?: UiProgressValue;
}

export interface UiStageItemProps extends UiHtmlProps {
  readonly item: UiStageItem;
  readonly onSelect?: (id: string) => void;
  readonly testId?: string;
}

export interface UiStageListProps extends UiHtmlProps {
  readonly items: readonly UiStageItem[];
  readonly label: string;
  readonly selected?: string;
  readonly onSelect?: (id: string) => void;
  readonly filterLabel?: string;
  readonly emptyFilterLabel?: string;
  readonly collapsible?: boolean;
  readonly testId?: string;
}

export interface UiWorkCollectionProps extends UiHtmlProps {
  readonly collection: UiCollectionViewProps;
  readonly title?: string;
  readonly description?: string;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiWorkViewProps extends UiHtmlProps {
  readonly title?: string;
  readonly description?: string;
  readonly summary?: ReactNode;
  readonly stages?: readonly UiStageItem[];
  readonly stageLabel?: string;
  readonly selectedStage?: string;
  readonly onSelectStage?: (id: string) => void;
  readonly collection?: UiCollectionViewProps;
  readonly collectionTitle?: string;
  readonly details?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiEventFeedProps extends UiHtmlProps {
  readonly collection: UiCollectionViewProps;
  readonly title?: string;
  readonly description?: string;
  readonly filters?: ReactNode;
  readonly embedded?: boolean;
  readonly actions?: ReactNode;
  readonly notice?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiRecordInspectorProps extends UiHtmlProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly facts?: readonly UiProgressMetric[];
  readonly progress?: UiProgressValue;
  readonly source?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiDetailInspectorItem {
  readonly id?: string;
  readonly label: string;
  readonly value?: ReactNode;
  readonly description?: string;
  readonly href?: string;
  readonly onSelect?: () => void;
  readonly active?: boolean;
  readonly children?: ReactNode;
}

export interface UiDetailInspectorProps extends UiHtmlProps {
  readonly title?: string;
  readonly description?: string;
  readonly items: readonly UiDetailInspectorItem[];
  readonly form?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiWorkspaceSettingsSection {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly group?: "personal" | "admin";
  readonly href?: string;
  readonly icon?: string;
  readonly onSelect?: () => void;
}

export interface UiWorkspaceSettingsProps extends UiHtmlProps {
  readonly title: string;
  readonly description?: string;
  readonly access?: string;
  readonly sections: readonly UiWorkspaceSettingsSection[];
  readonly active?: string;
  readonly personalLabel?: string;
  readonly adminLabel?: string;
  readonly onSelect?: (id: string) => void;
  readonly actions?: ReactNode;
  readonly showingSection?: boolean;
  readonly headingId?: string;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiAutomationWorkspaceTab {
  readonly id: string;
  readonly label: string;
}

export interface UiAutomationWorkspaceProps extends UiHtmlProps {
  readonly title: string;
  readonly tabs?: readonly UiAutomationWorkspaceTab[];
  readonly activeTab?: string;
  readonly onSelectTab?: (id: string) => void;
  readonly actions?: ReactNode;
  readonly header?: ReactNode;
  readonly notice?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}
