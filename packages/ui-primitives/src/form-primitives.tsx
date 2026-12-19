import type { FormHTMLAttributes, HTMLAttributes, LabelHTMLAttributes } from "react";
import { spaceClasses, type SpaceAround } from "./spacing.ts";
import { cn, flags } from "./utils.ts";

export function PageArticle(props: HTMLAttributes<HTMLElement>) {
  return <article {...props} />;
}

export function DefinitionList({
  columns,
  ruled,
  className,
  ...props
}: HTMLAttributes<HTMLDListElement> & { columns?: boolean; ruled?: boolean }) {
  return (
    <dl
      className={cn(
        columns && "m-0 grid grid-cols-1 gap-x-4 text-body md:grid-cols-[max-content_minmax(0,1fr)]",
        columns && !ruled && "gap-y-1",
        ruled && "ui-definition-list-ruled border-t border-[var(--border-subtle)]",
        className,
      )}
      {...props}
    />
  );
}

export function DefinitionRow({
  warning,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { readonly warning?: boolean }) {
  return <div className={cn(warning ? "fact-warning" : "ui-definition-row", className)} {...props} />;
}

export function DefinitionTerm(props: HTMLAttributes<HTMLElement>) {
  return <dt {...props} />;
}

export function DefinitionValue(props: HTMLAttributes<HTMLElement>) {
  return <dd {...props} />;
}

export function Form({
  dialog,
  className,
  ...props
}: FormHTMLAttributes<HTMLFormElement> & { readonly dialog?: boolean }) {
  return (
    <form
      className={cn(dialog ? "flex min-h-0 flex-1 flex-col gap-0" : "my-4 max-w-2xl space-y-4", className)}
      {...props}
    />
  );
}

interface FieldLabelProps extends LabelHTMLAttributes<HTMLLabelElement> {
  readonly stacked?: boolean;
  readonly inline?: boolean;
  readonly block?: boolean;
  readonly small?: boolean;
  readonly muted?: boolean;
  readonly emphasis?: boolean;
  readonly pushed?: boolean;
  readonly space?: SpaceAround;
}

export function FieldLabel({
  stacked,
  inline,
  block,
  small,
  muted,
  emphasis,
  pushed,
  space,
  className,
  ...props
}: FieldLabelProps) {
  const classes = cn(
    flags([
      [stacked, "grid gap-1"],
      [inline, "flex items-center gap-2"],
      [block, "block"],
      [small, "text-small"],
      [muted, "text-muted"],
      [emphasis, "font-medium"],
      [pushed, "ml-auto"],
    ]),
    spaceClasses(space),
    className,
  );
  return <label {...(classes === "" ? {} : { className: classes })} {...props} />;
}

export function ContentsSidebar({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <aside
      className={cn(
        "hidden wide:order-last wide:block wide:sticky wide:top-4 wide:max-h-[calc(100dvh-10rem)] wide:overflow-y-auto",
        className,
      )}
      {...props}
    />
  );
}

export function ClippedLabel({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn("min-w-0 max-w-[12rem] truncate", className)} {...props} />;
}
