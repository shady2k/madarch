import type { ReactNode } from "./runtime.ts";
import type { UiHtmlProps, UiRef } from "./components.ts";
import type { UiSpaceAround } from "./text-components.ts";

export interface UiCheckboxProps extends UiHtmlProps {
  readonly checked?: boolean | "indeterminate";
  readonly defaultChecked?: boolean | "indeterminate";
  readonly onCheckedChange?: (checked: boolean | "indeterminate") => void;
  readonly name?: string;
  readonly value?: string | number | readonly string[];
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly ref?: UiRef<HTMLButtonElement>;
}

export interface UiChoiceCardProps extends UiHtmlProps {
  readonly htmlFor?: string;
  readonly description?: string;
  readonly children?: ReactNode;
}

export interface UiDateTimeLabels {
  readonly none: string;
  readonly title: string;
  readonly clear: string;
  readonly done: string;
  readonly hour: string;
  readonly minute: string;
  readonly second: string;
  readonly previous: string;
  readonly next: string;
  readonly close: string;
  readonly invalid: string;
}

export interface UiDateTimePanelProps extends UiHtmlProps {
  readonly value: string;
  readonly locale?: string;
  readonly labels?: Partial<UiDateTimeLabels>;
  readonly onCommit: (value: string) => void;
  readonly onClear?: () => void;
  readonly testId?: string;
}

export interface UiDateTimeFieldProps extends UiHtmlProps {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly locale?: string;
  readonly labels?: Partial<UiDateTimeLabels>;
  readonly testId?: string;
  readonly disabled?: boolean;
}

export interface UiRadioGroupOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export interface UiRadioGroupProps extends UiHtmlProps {
  readonly options: readonly UiRadioGroupOption[];
  readonly value?: string;
  readonly defaultValue?: string;
  readonly onValueChange?: (value: string) => void;
  readonly name?: string;
  readonly required?: boolean;
  readonly disabled?: boolean;
  readonly orientation?: "horizontal" | "vertical";
  readonly loop?: boolean;
  readonly space?: UiSpaceAround;
  readonly testId?: string;
}

export interface UiSegmentedChoiceOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly dot?: boolean;
  readonly testId?: string;
}

export interface UiSegmentedChoiceProps extends UiHtmlProps {
  readonly label: string;
  readonly value: string;
  readonly options: readonly UiSegmentedChoiceOption[];
  readonly onChange: (value: string) => void;
  readonly size?: "default" | "compact";
  readonly fit?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export type UiSegmentedBarPalette = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface UiSegmentedBarSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly formattedValue: string;
  readonly exactValue: string;
  readonly paletteIndex: UiSegmentedBarPalette;
}

export interface UiSegmentedBarProps extends UiHtmlProps {
  readonly label: string;
  readonly total: string;
  readonly totalTitle?: string;
  readonly badges?: readonly string[];
  readonly segments: readonly UiSegmentedBarSegment[];
  readonly estimated?: boolean;
  readonly emptyText?: string;
  readonly summaryLabel: string;
  readonly space?: UiSpaceAround;
  readonly testId?: string;
}

export interface UiToggleProps extends UiHtmlProps {
  readonly pressed?: boolean;
  readonly defaultPressed?: boolean;
  readonly onPressedChange?: (pressed: boolean) => void;
  readonly disabled?: boolean;
  readonly type?: "button" | "submit" | "reset";
  readonly children?: ReactNode;
  readonly ref?: UiRef<HTMLButtonElement>;
}
