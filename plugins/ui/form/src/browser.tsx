import {
  Fragment,
  useEffect,
  useRef,
  type FormHTMLAttributes,
  type HTMLAttributes,
  type LabelHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  cn,
  type UiFieldLabelProps,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { FormField, renderFormLayout } from "./form-parts.tsx";

const LABEL_FLAGS: ReadonlyArray<readonly [keyof UiFieldLabelProps, string]> = [
  ["stacked", "grid gap-1"],
  ["inline", "flex items-center gap-2"],
  ["block", "block"],
  ["small", "text-small"],
  ["muted", "text-muted"],
  ["emphasis", "font-medium"],
  ["pushed", "ml-auto"],
];

function renderFieldLabel(raw: UiFieldLabelProps): ReactElement {
  const {
    stacked: _1,
    inline: _2,
    block: _3,
    small: _4,
    muted: _5,
    emphasis: _6,
    pushed: _7,
    className,
    error,
    children,
    ...rest
  } = raw;
  void [_1, _2, _3, _4, _5, _6, _7];
  const flagClasses = LABEL_FLAGS.map(([key, cls]) => (raw[key] ? cls : undefined));
  const classes = cn(...flagClasses, className);
  return (
    <label {...(classes !== "" ? { className: classes } : {})} {...(rest as LabelHTMLAttributes<HTMLLabelElement>)}>
      {children as ReactNode}
      {error && (
        <span id={error.id} role="alert" className="text-small text-ink">
          {error.message}
        </span>
      )}
    </label>
  );
}

export function renderFormActions(raw: UiFormActionsProps): ReactElement {
  const { className, children, ...rest } = raw;
  return (
    <div className={cn("ui-form-actions", className)} {...(rest as HTMLAttributes<HTMLDivElement>)}>
      {children as ReactNode}
    </div>
  );
}

export default function FormPlugin({
  context,
  props,
}: UiReactComponentProps<
  UiFormProps | UiFieldLabelProps | UiFormActionsProps | UiFormLayoutProps | UiFormFieldProps
>): ReactElement {
  const raw = props ?? context.props ?? {};
  switch (context.componentId) {
    case "ui.field-label":
      return renderFieldLabel(raw as UiFieldLabelProps);
    case "ui.form-actions":
      return renderFormActions(raw as UiFormActionsProps);
    case "ui.form-layout":
      return renderFormLayout(raw as UiFormLayoutProps);
    case "ui.form-field":
      return <FormField {...(raw as UiFormFieldProps)} />;
    default:
      return <Form {...(raw as UiFormProps)} />;
  }
}

function Form({ focusInvalid, dialog, stacked, embedded, className, children, ...rest }: UiFormProps): ReactElement {
  const form = useRef<HTMLFormElement>(null);
  const focusFirstInvalid = (): void => {
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')?.focus();
  };
  useEffect(() => {
    if (focusInvalid) focusFirstInvalid();
  }, [focusInvalid]);
  const layout = stacked ? "flex flex-col gap-4" : "space-y-4";
  const bodyLayout = dialog
    ? "flex min-h-0 flex-1 flex-col gap-0"
    : embedded
      ? cn("ui-form-embedded", layout)
      : cn("my-4 max-w-2xl", layout);
  return (
    <form
      ref={form}
      {...(dialog ? { "data-dialog": "true" } : {})}
      onSubmitCapture={focusInvalid ? focusFirstInvalid : undefined}
      className={cn("ui-form", bodyLayout, className)}
      {...(rest as FormHTMLAttributes<HTMLFormElement>)}
    >
      <Fragment>{children as ReactNode}</Fragment>
    </form>
  );
}
