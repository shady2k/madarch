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
  type UiFormProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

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
        <span id={error.id} className="text-small text-ink">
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
}: UiReactComponentProps<UiFormProps | UiFieldLabelProps | UiFormActionsProps>): ReactElement {
  if (context.componentId === "ui.field-label") {
    return renderFieldLabel((props ?? context.props ?? {}) as UiFieldLabelProps);
  }
  if (context.componentId === "ui.form-actions") {
    return renderFormActions((props ?? context.props ?? {}) as UiFormActionsProps);
  }
  return <Form {...((props ?? context.props ?? {}) as UiFormProps)} />;
}

function Form({ focusInvalid, dialog, stacked, className, children, ...rest }: UiFormProps): ReactElement {
  const form = useRef<HTMLFormElement>(null);
  const focusFirstInvalid = (): void => {
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not(:disabled)')?.focus();
  };
  useEffect(() => {
    if (focusInvalid) focusFirstInvalid();
  }, [focusInvalid]);
  const layout = stacked ? "flex flex-col gap-4" : "space-y-4";
  return (
    <form
      ref={form}
      onSubmitCapture={focusInvalid ? focusFirstInvalid : undefined}
      className={cn(
        "ui-form",
        dialog ? "flex min-h-0 flex-1 flex-col gap-0" : cn("my-4 max-w-2xl", layout),
        className,
      )}
      {...(rest as FormHTMLAttributes<HTMLFormElement>)}
    >
      <Fragment>{children as ReactNode}</Fragment>
    </form>
  );
}
