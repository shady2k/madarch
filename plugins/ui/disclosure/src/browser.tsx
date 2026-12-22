import { useId, type ReactElement, type ReactNode } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";

interface DisclosureProps {
  readonly label: string;
  readonly children?: ReactNode;
}

export default function Disclosure({ props }: UiReactComponentProps<DisclosureProps>): ReactElement | null {
  const bodyId = useId();
  if (!props) return null;
  return (
    <details className="ui-disclosure rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3 text-ink">
      <summary
        aria-controls={bodyId}
        className="cursor-pointer rounded-[var(--radius-row)] text-small font-medium text-ink hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
      >
        {props.label}
      </summary>
      <div id={bodyId} className="disclosure-body mt-2 min-w-0 text-small text-secondary">
        {props.children}
      </div>
    </details>
  );
}
