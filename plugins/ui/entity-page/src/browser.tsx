import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import { cn, type UiButtonProps, type UiEntityPageProps, type UiReactComponentProps } from "@madarch/contract-ui";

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

function headerWithAsideJump(
  context: UiReactComponentProps["context"],
  header: unknown,
  label: string | undefined,
  onJump: () => void,
) {
  if (!label) return header;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      {header as ReactNode}
      <div className="flex justify-end min-[741px]:hidden">
        <Button variant="ghost" size="sm" onClick={onJump}>
          {label} ↓
        </Button>
      </div>
    </>
  );
}

function AsideSlot({
  asideRef,
  children,
}: {
  readonly asideRef: RefObject<HTMLDivElement | null>;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot="aside"
      ref={asideRef}
      tabIndex={-1}
      className="flex min-w-0 flex-col gap-4 min-[741px]:sticky min-[741px]:top-4"
    >
      {children}
    </div>
  );
}

export default function EntityPagePlugin({ context, props }: UiReactComponentProps<UiEntityPageProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiEntityPageProps;
  const { main, aside, hasAside } = slots(raw);
  const asideRef = useRef<HTMLDivElement>(null);
  const header = headerWithAsideJump(context, raw.header, raw.asideJumpLabel, () => {
    asideRef.current?.focus({ preventScroll: true });
    asideRef.current?.scrollIntoView({ block: "start" });
  });
  return (
    <article
      data-testid={str(raw.testId) ?? "entity-page"}
      className={cn("ui-entity-page flex min-w-0 flex-col gap-4", raw.className)}
    >
      {optionalSlot("header", header)}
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
        {hasAside ? <AsideSlot asideRef={asideRef}>{aside}</AsideSlot> : null}
      </div>
      {optionalSlot("footer", raw.footer)}
    </article>
  );
}
