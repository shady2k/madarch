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
    <details className="rounded-md border border-line px-3 py-2">
      <summary aria-controls={bodyId} className="cursor-pointer text-small font-medium text-ink">
        {props.label}
      </summary>
      <div id={bodyId} className="mt-2 text-small text-secondary">
        {props.children}
      </div>
    </details>
  );
}
