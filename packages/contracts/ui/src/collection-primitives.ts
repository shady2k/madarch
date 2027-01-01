import type { ReactNode } from "./runtime.ts";
import type { UiButtonSize, UiButtonVariant, UiHtmlProps } from "./components.ts";

export type UiCollectionMessageKind = "count" | "filter" | "empty" | "message";

export interface UiCollectionMessageProps extends UiHtmlProps {
  readonly kind?: UiCollectionMessageKind;
  readonly text?: string;
  readonly title?: string;
  readonly description?: string;
  readonly count?: number;
  readonly shown?: number;
  readonly total?: number;
  readonly selected?: number;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiCollectionToolsProps extends UiHtmlProps {
  readonly search?: string;
  readonly onSearch?: (text: string) => void;
  readonly searchLabel?: string;
  readonly searchPlaceholder?: string;
  readonly searchTestId?: string;
  readonly inputClassName?: string;
  readonly filters?: ReactNode;
  readonly actions?: ReactNode;
  readonly message?: ReactNode;
  readonly children?: ReactNode;
  readonly testId?: string;
}

export interface UiCollectionActionItem {
  readonly id: string;
  readonly label?: ReactNode;
  readonly ariaLabel?: string;
  readonly icon?: string;
  readonly variant?: UiButtonVariant;
  readonly size?: UiButtonSize;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly href?: string;
  readonly testId?: string;
  readonly onClick?: () => void;
}

export interface UiCollectionActionsProps extends UiHtmlProps {
  readonly actions?: readonly UiCollectionActionItem[];
  readonly children?: ReactNode;
  readonly label?: string;
  readonly align?: "start" | "center" | "end";
  readonly testId?: string;
}

export interface UiEntityRowProps extends UiHtmlProps {
  readonly label: ReactNode;
  readonly href?: string;
  readonly onOpen?: () => void;
  readonly description?: ReactNode;
  readonly context?: ReactNode;
  readonly source?: ReactNode;
  readonly meta?: ReactNode;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly actions?: ReactNode;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export interface UiCollectionEntryProps extends UiEntityRowProps {
  readonly stage?: string;
  readonly stageLabel?: string;
  readonly onSelect?: () => void;
  readonly onKeyDown?: (event: { readonly key: string; readonly preventDefault?: () => void }) => void;
}

export interface UiRecordPickerItem {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly context?: string;
  readonly source?: ReactNode;
  readonly meta?: ReactNode;
  readonly stage?: string;
  readonly stageLabel?: string;
  readonly disabled?: boolean;
}

export interface UiRecordPickerView {
  readonly id: string;
  readonly label: string;
}

export interface UiRecordPickerPage {
  readonly offset: number;
  readonly limit: number;
  readonly total?: number;
  readonly loading?: boolean;
  readonly onPage?: (offset: number) => void;
}

export interface UiRecordPickerProps extends UiHtmlProps {
  readonly items: readonly UiRecordPickerItem[];
  readonly selectedId?: string;
  readonly value?: string;
  readonly query?: string;
  readonly searchLabel?: string;
  readonly searchPlaceholder?: string;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly emptyText?: string;
  readonly total?: number;
  readonly countLabel?: string;
  readonly prevLabel?: string;
  readonly nextLabel?: string;
  readonly views?: readonly UiRecordPickerView[];
  readonly view?: string;
  readonly viewLabel?: string;
  readonly onQueryChange?: (text: string) => void;
  readonly onViewChange?: (view: string) => void;
  readonly onSelect?: (id: string) => void;
  readonly onOpen?: (id: string) => void;
  readonly currentLabel?: string;
  readonly currentHref?: string;
  readonly onCurrent?: () => void;
  readonly page?: UiRecordPickerPage;
  readonly testId?: string;
  readonly children?: ReactNode;
}
