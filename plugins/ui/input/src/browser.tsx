import { useId, type InputHTMLAttributes, type ReactElement } from "react";
import { cn, type UiInputProps, type UiReactComponentProps } from "@madarch/contract-ui";

const INPUT_CLASS =
  "ui-input h-[var(--control-page)] w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-small text-ink outline-none placeholder:text-muted placeholder:opacity-100 aria-invalid:border-ink aria-invalid:ring-2 aria-invalid:ring-ink/30 focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-50";

export default function InputPlugin({ context, props }: UiReactComponentProps<UiInputProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiInputProps;
  const fallbackId = useId();
  const type = raw.type ?? "text";
  const shellSearch = Boolean(raw.shellSearch);
  const disabled = Boolean(raw.disabled);
  const readOnly = Boolean(raw.readOnly);
  const rawInvalid = raw["aria-invalid"];
  const ariaInvalid = rawInvalid === undefined || rawInvalid === false ? "false" : String(rawInvalid);
  const { shellSearch: _ss, className, ref, id, ...rest } = raw;
  void _ss;

  return (
    <input
      ref={ref}
      id={id ?? fallbackId}
      type={type}
      data-type={type}
      data-shell-search={String(shellSearch)}
      data-disabled={String(disabled)}
      data-read-only={String(readOnly)}
      data-aria-invalid={ariaInvalid}
      className={cn(INPUT_CLASS, shellSearch && "shell-search-input h-[34px] rounded-[var(--radius-card)]", className)}
      {...(rest as InputHTMLAttributes<HTMLInputElement>)}
    />
  );
}
