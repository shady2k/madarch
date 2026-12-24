import { type FormHTMLAttributes, type ReactNode } from "react";
import {
  cn,
  type UiFieldLabelProps,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import {
  renderFieldLabel,
  renderFormActions,
  renderFormField,
  renderFormLayout,
} from "./form-parts.tsx";

function firstInvalid(form: HTMLFormElement): HTMLElement | undefined {
  for (const element of Array.from(form.elements)) {
    if (element instanceof HTMLElement && element.getAttribute("aria-invalid") === "true") return element;
  }
  return undefined;
}

function refocusInvalid(form: HTMLFormElement): void {
  setTimeout(() => {
    if (!form.isConnected) return;
    const next = firstInvalid(form);
    if (next) next.focus();
  }, 0);
}

type SubmitHandler = NonNullable<FormHTMLAttributes<HTMLFormElement>["onSubmit"]>;

function formLayoutClass(raw: UiFormProps): string {
  if (raw.dialog) return "flex min-h-0 flex-1 flex-col gap-0";
  if (raw.stacked) return "flex flex-col gap-4";
  return "grid grid-cols-1 gap-4";
}

function renderForm(raw: UiFormProps): ReactNode {
  const { dialog: _dialog, stacked: _stacked, className, children, onSubmit, ...rest } = raw;
  void [_dialog, _stacked];
  const handleSubmit: SubmitHandler = (event) => {
    const form = event.currentTarget;
    const invalid = firstInvalid(form);
    if (invalid) {
      event.preventDefault();
      invalid.focus();
      return;
    }
    onSubmit?.(event);
    if (event.defaultPrevented) refocusInvalid(form);
  };
  return (
    <form
      className={cn("ui-form my-4 max-w-2xl", formLayoutClass(raw), className)}
      {...(rest as FormHTMLAttributes<HTMLFormElement>)}
      onSubmit={handleSubmit}
    >
      {children as ReactNode}
    </form>
  );
}

export default function FormPlugin({
  context,
  props,
}: UiReactComponentProps<
  UiFormProps | UiFieldLabelProps | UiFormLayoutProps | UiFormActionsProps | UiFormFieldProps
>): ReactNode {
  const raw = (props ?? context.props ?? {}) as
    | UiFormProps
    | UiFieldLabelProps
    | UiFormLayoutProps
    | UiFormActionsProps
    | UiFormFieldProps;
  switch (context.componentId) {
    case "ui.field-label":
      return renderFieldLabel(raw as UiFieldLabelProps);
    case "ui.form-layout":
      return renderFormLayout(raw as UiFormLayoutProps);
    case "ui.form-actions":
      return renderFormActions(raw as UiFormActionsProps);
    case "ui.form-field":
      return renderFormField(raw as UiFormFieldProps);
    default:
      return renderForm(raw as UiFormProps);
  }
}
