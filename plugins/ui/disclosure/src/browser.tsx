import type { ReactElement, ReactNode } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";

interface DisclosureProps {
  readonly label: string;
  readonly children?: ReactNode;
}

export default function Disclosure({ props }: UiReactComponentProps<DisclosureProps>): ReactElement | null {
  if (!props) return null;
  return (
    <details className="rounded-md border border-line px-3 py-2">
      <summary className="cursor-pointer text-small font-medium text-ink">{props.label}</summary>
      <div className="mt-2 text-small text-secondary">{props.children}</div>
    </details>
  );
}
