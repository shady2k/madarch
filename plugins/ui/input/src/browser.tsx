import { useId, type InputHTMLAttributes, type ReactElement } from "react";
import type { UiInputProps, UiReactComponentProps } from "@madarch/contract-ui";
import { Input } from "@madarch/ui-primitives";

export default function InputPlugin({ context, props }: UiReactComponentProps<UiInputProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiInputProps;
  const fallbackId = useId();
  const type = raw.type ?? "text";
  const shellSearch = Boolean(raw.shellSearch);
  const disabled = Boolean(raw.disabled);
  const readOnly = Boolean(raw.readOnly);
  const ariaInvalid = raw["aria-invalid"] === true || raw["aria-invalid"] === "true";
  const { shellSearch: _ss, className, ref, id, ...rest } = raw;
  void _ss;

  return (
    <Input
      ref={ref}
      id={id ?? fallbackId}
      type={type}
      shellSearch={shellSearch}
      data-type={type}
      data-shell-search={String(shellSearch)}
      data-disabled={String(disabled)}
      data-read-only={String(readOnly)}
      data-aria-invalid={String(ariaInvalid)}
      className={className}
      {...(rest as InputHTMLAttributes<HTMLInputElement>)}
    />
  );
}
