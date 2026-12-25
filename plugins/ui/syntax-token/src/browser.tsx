import type { ReactElement, ReactNode } from "react";
import { cn, type UiReactComponentProps, type UiSyntaxTokenKind, type UiSyntaxTokenProps } from "@madarch/contract-ui";

const KIND_CLASS: Record<UiSyntaxTokenKind, string | undefined> = {
  plain: undefined,
  keyword: "tok-keyword",
  string: "tok-string",
  comment: "tok-comment",
  number: "tok-number",
};

export default function SyntaxTokenComponent({
  context,
  props,
}: UiReactComponentProps<UiSyntaxTokenProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSyntaxTokenProps;
  const { kind = "plain", colors, fontStyle = 0, className, children, ...rest } = raw;
  void colors;
  const classes = cn(
    "ui-syntax-token shiki-token",
    KIND_CLASS[kind],
    Boolean(fontStyle & 1) && "italic",
    Boolean(fontStyle & 2) && "font-semibold",
    Boolean(fontStyle & 4) && "underline",
    className,
  );
  return (
    <span {...rest} data-kind={kind} className={classes}>
      {children as ReactNode}
    </span>
  );
}
