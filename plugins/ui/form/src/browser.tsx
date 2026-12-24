import { Fragment, type FormHTMLAttributes, type LabelHTMLAttributes, type ReactElement, type ReactNode } from "react";
import { cn, type UiFieldLabelProps, type UiFormProps, type UiReactComponentProps } from "@madarch/contract-ui";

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
    children,
    ...rest
  } = raw;
  void [_1, _2, _3, _4, _5, _6, _7];
  const flagClasses = LABEL_FLAGS.map(([key, cls]) => (raw[key] ? cls : undefined));
  const classes = cn(...flagClasses, className);
  return (
    <label {...(classes !== "" ? { className: classes } : {})} {...(rest as LabelHTMLAttributes<HTMLLabelElement>)}>
      {children as ReactNode}
    </label>
  );
}

export default function FormPlugin({
  context,
  props,
}: UiReactComponentProps<UiFormProps | UiFieldLabelProps>): ReactElement {
  if (context.componentId === "ui.field-label") {
    return renderFieldLabel((props ?? context.props ?? {}) as UiFieldLabelProps);
  }
  const raw = (props ?? context.props ?? {}) as UiFormProps;
  const { dialog, stacked, className, children, ...rest } = raw;
  const layout = stacked ? "flex flex-col gap-4" : "space-y-4";
  return (
    <form
      className={cn(dialog ? "flex min-h-0 flex-1 flex-col gap-0" : cn("my-4 max-w-2xl", layout), className)}
      {...(rest as FormHTMLAttributes<HTMLFormElement>)}
    >
      <Fragment>{children as ReactNode}</Fragment>
    </form>
  );
}
