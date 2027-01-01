import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";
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

type ReadingMode = "text" | "code" | "diagram";

function readingMode(root: HTMLElement): ReadingMode {
  const hasDocumentDiagram = Array.from(root.querySelectorAll(".diagram-frame")).some(
    (frame) => !frame.closest("[data-around-diagram]"),
  );
  return hasDocumentDiagram ? "diagram" : root.querySelector(".ui-code-frame") ? "code" : "text";
}

function useAsidePreference(documentRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [mode, setMode] = useState<ReadingMode>("text");
  const [choices, setChoices] = useState<Partial<Record<ReadingMode, boolean>>>({});
  useEffect(() => {
    const root = documentRef.current;
    if (!enabled || !root) return;
    const update = () => {
      setMode(readingMode(root));
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
    };
  }, [documentRef, enabled]);
  const key = `madarch:entity-page:aside:${mode}`;
  let stored: string | null = null;
  try {
    stored = globalThis.localStorage.getItem(key) ?? null;
  } catch {
    // Storage may be unavailable; keep working for this mount.
  }
  const open = choices[mode] ?? stored !== "closed";
  return {
    open,
    toggle: () => {
      setChoices({ ...choices, [mode]: !open });
      try {
        globalThis.localStorage.setItem(key, open ? "closed" : "open");
      } catch {
        // The in-memory choice still applies.
      }
    },
  };
}

function AsideSlot({
  asideRef,
  children,
  id,
  collapsed,
  collapseButton,
}: {
  readonly id: string;
  readonly collapsed: boolean;
  readonly asideRef: RefObject<HTMLDivElement | null>;
  readonly children: ReactNode;
  readonly collapseButton?: ReactNode;
}) {
  return (
    <div
      data-slot="aside"
      id={id}
      ref={asideRef}
      tabIndex={-1}
      className={cn(
        "relative flex min-w-0 flex-col gap-4 min-[741px]:sticky min-[741px]:top-4",
        collapsed && "min-[741px]:hidden",
      )}
    >
      {collapseButton}
      {children}
    </div>
  );
}

function useAsideNavigation(asideRef: RefObject<HTMLDivElement | null>, documentRef: RefObject<HTMLDivElement | null>) {
  const jumpOrigin = useRef<HTMLElement | null>(null);
  return {
    jump: () => {
      jumpOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      asideRef.current?.focus({ preventScroll: true });
      asideRef.current?.scrollIntoView({ block: "start" });
    },
    returnToReading: () => {
      const origin = jumpOrigin.current ?? documentRef.current;
      origin?.focus({ preventScroll: true });
      origin?.scrollIntoView({ block: "center" });
    },
  };
}

function asideCollapseButton(
  context: UiReactComponentProps["context"],
  disclosure: NonNullable<UiEntityPageProps["asideDisclosure"]>,
  id: string,
  preference: ReturnType<typeof useAsidePreference>,
) {
  if (!preference.open) return null;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="hidden min-[741px]:block absolute end-0 top-0 z-10">
      <Button
        variant="outline"
        size="icon-sm"
        icon="panel-right-close"
        aria-controls={id}
        aria-expanded={true}
        aria-label={disclosure.label}
        title={disclosure.label}
        data-testid="entity-page-aside-collapse"
        onClick={preference.toggle}
      />
    </div>
  );
}

function asideControls(
  context: UiReactComponentProps["context"],
  disclosure: UiEntityPageProps["asideDisclosure"],
  id: string,
  preference: ReturnType<typeof useAsidePreference>,
  returnToReading: () => void,
) {
  if (!disclosure) return {};
  const Button = context.component<UiButtonProps>("ui.button");
  return {
    header: disclosure.renderHeader(
      preference.open ? null : (
        <div className="ms-auto hidden min-[741px]:block">
          <Button
            variant="outline"
            size="sm"
            aria-controls={id}
            aria-expanded={false}
            onClick={preference.toggle}
          >
            {disclosure.label}
          </Button>
        </div>
      ),
    ),
    collapse: asideCollapseButton(context, disclosure, id, preference),
    back: (
      <div className="min-[741px]:hidden">
        <Button variant="ghost" size="sm" onClick={returnToReading}>
          {disclosure.returnLabel}
        </Button>
      </div>
    ),
  };
}

function bodyLayout(hasAside: boolean, collapsed: boolean): string {
  if (!hasAside) return "min-w-0";
  return cn(
    "min-w-0 grid grid-cols-1 items-start gap-6",
    !collapsed && "min-[741px]:grid-cols-[minmax(0,1fr)_320px]",
  );
}

export default function EntityPagePlugin({ context, props }: UiReactComponentProps<UiEntityPageProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiEntityPageProps;
  const { main, aside, hasAside } = slots(raw);
  const asideRef = useRef<HTMLDivElement>(null);
  const documentRef = useRef<HTMLDivElement>(null);
  const asideId = useId();
  const disclosure = raw.asideDisclosure;
  const preference = useAsidePreference(documentRef, Boolean(disclosure));
  const navigation = useAsideNavigation(asideRef, documentRef);
  const controls = asideControls(context, disclosure, asideId, preference, navigation.returnToReading);
  const header = headerWithAsideJump(context, controls.header ?? raw.header, raw.asideJumpLabel, navigation.jump);
  const collapsed = Boolean(disclosure) && !preference.open;
  const layout = bodyLayout(hasAside, collapsed);
  return (
    <article
      data-testid={str(raw.testId) ?? "entity-page"}
      className={cn("ui-entity-page flex min-w-0 flex-col gap-4", raw.className)}
    >
      {optionalSlot("header", header)}
      {optionalSlot("tabs", raw.tabs)}
      <div data-slot="body" className={layout}>
        <div ref={documentRef} tabIndex={-1} data-slot="document" className="flex min-w-0 flex-col gap-4">
          {main}
        </div>
        {hasAside ? (
          <AsideSlot asideRef={asideRef} id={asideId} collapsed={collapsed} collapseButton={controls.collapse}>
            {aside}
            {controls.back}
          </AsideSlot>
        ) : null}
      </div>
      {optionalSlot("footer", raw.footer)}
    </article>
  );
}
