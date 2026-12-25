import { useId, type InputHTMLAttributes, type ReactElement } from "react";
import {
  cn,
  type UiAriaBool,
  type UiInputProps,
  type UiInputType,
  type UiReactComponentProps,
  type UiRef,
} from "@madarch/contract-ui";

const INPUT_CLASS =
  "ui-input w-full rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-ink outline-none placeholder:text-muted placeholder:opacity-100 aria-invalid:border-[var(--facet-risk)] aria-invalid:ring-2 aria-invalid:ring-[var(--facet-risk-line)] focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page disabled:cursor-not-allowed disabled:opacity-50";

const INPUT_SIZE_CLASS = {
  default: "h-[var(--control-page)] text-small",
  lg: "h-12 text-[16px]",
} as const;

interface NativeInputState {
  readonly type: UiInputType;
  readonly ref: UiRef<HTMLInputElement> | undefined;
  readonly invalid: UiAriaBool | "grammar" | "spelling";
}

function nativeInputState({ type = "text", ref, "aria-invalid": invalid = false }: UiInputProps): NativeInputState {
  return { type, ref, invalid };
}

export default function InputPlugin({ context, props }: UiReactComponentProps<UiInputProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiInputProps;
  const fallbackId = useId();
  const { type, ref, invalid } = nativeInputState(raw);
  const shellSearch = Boolean(raw.shellSearch);
  const disabled = Boolean(raw.disabled);
  const readOnly = Boolean(raw.readOnly);
  const { size = "default", shellSearch: _ss, className, ref: _ref, id, ...rest } = raw;
  void [_ss, _ref];

  return (
    <input
      ref={ref}
      id={id ?? fallbackId}
      type={type}
      data-type={type}
      data-size={size}
      data-shell-search={String(shellSearch)}
      data-disabled={String(disabled)}
      data-read-only={String(readOnly)}
      data-aria-invalid={String(invalid)}
      className={cn(
        type === "checkbox" ? "size-4 accent-ink" : cn(INPUT_CLASS, INPUT_SIZE_CLASS[size]),
        shellSearch && "shell-search-input h-[34px] rounded-[var(--radius-card)]",
        className,
      )}
      {...(rest as InputHTMLAttributes<HTMLInputElement>)}
    />
  );
}
