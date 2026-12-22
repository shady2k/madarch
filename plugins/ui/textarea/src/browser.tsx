import { useId, type ReactElement, type TextareaHTMLAttributes } from "react";
import { cn, type UiReactComponentProps, type UiTextareaProps } from "@madarch/contract-ui";

const TEXTAREA_CLASS =
  "ui-textarea block min-h-[var(--control-page)] w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-2 text-body text-ink hover:enabled:border-[var(--text-muted)] outline-none placeholder:text-muted aria-invalid:border-ink aria-invalid:ring-2 aria-invalid:ring-ink/30 focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-50";

export default function TextareaPlugin({ context, props }: UiReactComponentProps<UiTextareaProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiTextareaProps;
  const fallbackId = useId();
  const disabled = Boolean(raw.disabled);
  const readOnly = Boolean(raw.readOnly);
  const rawInvalid = raw["aria-invalid"];
  const ariaInvalid = rawInvalid === undefined || rawInvalid === false ? "false" : String(rawInvalid);
  const { className, ref, id, rows = 3, ...rest } = raw;

  return (
    <textarea
      ref={ref}
      id={id ?? fallbackId}
      rows={rows}
      data-rows={String(rows)}
      data-disabled={String(disabled)}
      data-read-only={String(readOnly)}
      data-aria-invalid={ariaInvalid}
      className={cn(TEXTAREA_CLASS, className)}
      {...(rest as TextareaHTMLAttributes<HTMLTextAreaElement>)}
    />
  );
}
