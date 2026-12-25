import type { ReactElement, ReactNode } from "react";
import { cn, type UiChoiceCardProps, type UiFieldLabelProps, type UiReactComponentProps } from "@madarch/contract-ui";

const CHOICE_CARD_CLASS =
  "ui-choice-card flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-card)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-2 text-ink hover:bg-[var(--surface-hover)] has-[:is(:checked,[data-state=checked])]:border-[var(--text-muted)] has-[:is(:checked,[data-state=checked])]:bg-[var(--surface-active)] has-[:focus-visible]:outline-2 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50";
const DESCRIPTION_CLASS = "ui-choice-description text-small text-secondary";

export default function ChoiceCardPlugin({ context, props }: UiReactComponentProps<UiChoiceCardProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiChoiceCardProps;
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  const { className, children, description, htmlFor, ...rest } = raw;
  return (
    <Label className={cn(CHOICE_CARD_CLASS, className)} {...(htmlFor === undefined ? {} : { htmlFor })} {...rest}>
      {children as ReactNode}
      {description === undefined ? null : <span className={DESCRIPTION_CLASS}>{description}</span>}
    </Label>
  );
}
