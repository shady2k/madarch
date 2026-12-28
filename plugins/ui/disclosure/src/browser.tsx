import { useEffect, useId, useState, type ReactElement, type ReactNode } from "react";
import type { UiDisclosureProps, UiReactComponentProps } from "@madarch/contract-ui";

export default function Disclosure({ props }: UiReactComponentProps<UiDisclosureProps>): ReactElement | null {
  const bodyId = useId();
  const defaultOpen = props?.defaultOpen ?? false;
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    setOpen(defaultOpen);
  }, [defaultOpen]);
  if (!props) return null;
  return (
    <details
      className={
        props.appearance === "plain"
          ? "ui-disclosure border-b border-line py-2 text-ink"
          : "ui-disclosure rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3 text-ink"
      }
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary
        aria-controls={bodyId}
        className="cursor-pointer rounded-[var(--radius-row)] text-small font-medium text-ink hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
      >
        {props.label}
      </summary>
      <div id={bodyId} className="disclosure-body mt-2 min-w-0 text-small text-secondary">
        {props.children as ReactNode}
      </div>
    </details>
  );
}
