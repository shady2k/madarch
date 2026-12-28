import { useEffect, useId, useState, type ReactElement, type ReactNode } from "react";
import type { UiDisclosureProps, UiReactComponentProps } from "@madarch/contract-ui";

function surfaceClass(appearance: UiDisclosureProps["appearance"]): string {
  return appearance === "plain"
    ? "ui-disclosure border-b border-line py-2 text-ink"
    : "ui-disclosure rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3 text-ink";
}

function DisclosureBody({ id, children }: { readonly id: string; readonly children: unknown }): ReactElement {
  return (
    <div id={id} className="disclosure-body mt-2 min-w-0 text-small text-secondary">
      {children as ReactNode}
    </div>
  );
}

export default function Disclosure({ props }: UiReactComponentProps<UiDisclosureProps>): ReactElement | null {
  const bodyId = useId();
  const defaultOpen = props?.defaultOpen ?? false;
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    setOpen(defaultOpen);
  }, [defaultOpen]);
  if (!props) return null;
  if (props.collapsible === false) {
    return (
      <section className={surfaceClass(props.appearance)}>
        <h3 className="m-0 text-small font-medium text-ink">{props.label}</h3>
        <DisclosureBody id={bodyId}>{props.children}</DisclosureBody>
      </section>
    );
  }
  return (
    <details
      className={surfaceClass(props.appearance)}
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
      <DisclosureBody id={bodyId}>{props.children}</DisclosureBody>
    </details>
  );
}
