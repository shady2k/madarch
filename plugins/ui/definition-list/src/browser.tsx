import { createElement, type ReactElement, type ReactNode } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";

interface DefinitionListProps {
  readonly items: readonly { readonly id: string; readonly label: string; readonly value: ReactNode }[];
}

export default function DefinitionList({ props }: UiReactComponentProps<DefinitionListProps>): ReactElement {
  return createElement(
    "dl",
    { className: "m-0 grid gap-x-6 sm:grid-cols-2" },
    props?.items.map(({ id, label, value }) => (
      <div key={id} className="min-w-0 border-b border-line py-2">
        <dt className="text-meta text-muted">{label}</dt>
        <dd className="m-0 break-words text-small text-ink">{value}</dd>
      </div>
    )),
  );
}
