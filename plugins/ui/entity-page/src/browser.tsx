import type { ReactElement, ReactNode } from "react";
import { cn, type UiEntityPageProps, type UiReactComponentProps } from "@madarch/contract-ui";

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

function slots(raw: UiEntityPageProps): {
  readonly main: ReactNode;
  readonly aside: ReactNode;
  readonly hasAside: boolean;
} {
  const hasAside = raw.aside !== undefined || raw.properties !== undefined || raw.relations !== undefined;
  const aside = (
    <>
      {raw.properties as ReactNode}
      {raw.relations as ReactNode}
      {raw.aside as ReactNode}
    </>
  );
  return {
    main: (raw.document ?? raw.children) as ReactNode,
    aside,
    hasAside,
  };
}

function optionalSlot(name: string, children: unknown) {
  return children === undefined ? null : <div data-slot={name}>{children as ReactNode}</div>;
}

export default function EntityPagePlugin({ context, props }: UiReactComponentProps<UiEntityPageProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiEntityPageProps;
  const { main, aside, hasAside } = slots(raw);
  return (
    <article
      data-testid={str(raw.testId) ?? "entity-page"}
      className={cn("ui-entity-page flex min-w-0 flex-col gap-4", raw.className)}
    >
      {optionalSlot("header", raw.header)}
      {raw.tabs !== undefined ? (
        <div data-slot="tabs" className="min-w-0">
          {raw.tabs as ReactNode}
        </div>
      ) : null}
      <div
        data-slot="body"
        className={cn(
          "min-w-0",
          hasAside && "grid grid-cols-1 items-start gap-4 min-[741px]:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]",
        )}
      >
        <div data-slot="document" className="flex min-w-0 flex-col gap-4">
          {main}
        </div>
        {hasAside ? (
          <div data-slot="aside" className="flex min-w-0 flex-col gap-4 min-[741px]:sticky min-[741px]:top-4">
            {aside}
          </div>
        ) : null}
      </div>
      {optionalSlot("footer", raw.footer)}
    </article>
  );
}
