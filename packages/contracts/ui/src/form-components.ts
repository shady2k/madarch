import type { ReactNode } from "./runtime.ts";
import type { UiHtmlProps, UiInputChangeEvent, UiRef } from "./components.ts";

export interface UiTextareaProps extends UiHtmlProps {
  readonly name?: string;
  readonly value?: string;
  readonly defaultValue?: string;
  readonly placeholder?: string;
  readonly rows?: number;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly onChange?: (event: UiInputChangeEvent) => void;
  readonly ref?: UiRef<HTMLTextAreaElement>;
}

export interface UiChoiceMenuOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly separatorBefore?: boolean;
}

export interface UiChoiceMenuProps extends UiHtmlProps {
  readonly label: string;
  readonly value: string;
  readonly options: readonly UiChoiceMenuOption[];
  readonly onChange: (value: string) => void;
  readonly testId?: string;
  readonly className?: string;
  readonly loadingLabel?: string;
  readonly disabledReason?: string | null;
  readonly open?: boolean;
  readonly modal?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly labelled?: boolean;
  readonly compactIcon?: string;
}

export interface UiFormProps extends UiHtmlProps {
  readonly focusInvalid?: boolean;
  readonly dialog?: boolean;
  readonly stacked?: boolean;
  readonly embedded?: boolean;
  readonly onSubmit?: (event: { preventDefault: () => void }) => void;
  readonly children?: ReactNode;
}

export interface UiFormActionsProps extends UiHtmlProps {
  readonly children?: ReactNode;
}

export interface UiFormLayoutProps extends UiHtmlProps {
  readonly variant?: "default" | "field-action" | "inline";
  readonly children?: ReactNode;
}

export interface UiFormFieldProps extends UiHtmlProps {
  readonly label: string;
  readonly placeholder?: string;
  readonly hint?: string;
  readonly error?: string;
  readonly required?: boolean;
  readonly layout?: "default" | "compact";
  readonly children?: ReactNode;
}

export interface UiFieldLabelProps extends UiHtmlProps {
  readonly htmlFor?: string;
  readonly error?: { readonly id: string; readonly message: string };
  readonly stacked?: boolean;
  readonly inline?: boolean;
  readonly block?: boolean;
  readonly small?: boolean;
  readonly muted?: boolean;
  readonly emphasis?: boolean;
  readonly pushed?: boolean;
  readonly children?: ReactNode;
}

export type UiAlertVariant = "default" | "problem" | "warning";

export interface UiAlertProps extends UiHtmlProps {
  readonly variant?: UiAlertVariant;
  readonly title?: string;
  readonly children?: ReactNode;
}

export interface UiTabItem {
  readonly id: string;
  readonly label: string;
  readonly path?: readonly string[];
  readonly href?: string;
  readonly active?: boolean;
  readonly closable?: boolean;
}

export interface UiTabsProps extends UiHtmlProps {
  readonly items?: readonly UiTabItem[];
  readonly tabs?: readonly UiTabItem[];
  readonly activeId?: string;
  readonly label?: string;
  readonly variant?: "default" | "chrome";
  readonly fullWidth?: boolean;
  readonly compact?: boolean;
  readonly testId?: string;
  readonly closeLabel?: string | ((label: string) => string);
  readonly onSelect?: (id: string) => void;
  readonly onClose?: (id: string) => void;
}
