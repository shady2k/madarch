import { t } from "./messages.ts";
import { useEffect, useRef, type ReactElement, type ReactNode } from "react";
import {
  cn,
  record,
  type UiReactComponentProps,
  type UiReadingContentProps,
  type UiRenderOptions,
} from "@madarch/contract-ui";

interface TocItem {
  readonly id: string;
  readonly label: string;
}

function parseToc(raw: object | undefined): readonly TocItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const row = record(entry);
    return row && typeof row.id === "string" && typeof row.label === "string" ? [{ id: row.id, label: row.label }] : [];
  });
}

function resolveSource(context: UiReactComponentProps["context"], source: string | undefined): string {
  const data = record(context.data);
  for (const candidate of [source, data?.content, context.data]) {
    if (typeof candidate === "string") return candidate;
  }
  return "";
}

function syncActiveFragment(root: HTMLElement | null, activeFragmentId: string | undefined): void {
  if (!root) return;
  for (const el of root.querySelectorAll("[data-fragment-id]")) {
    const isActive = activeFragmentId !== undefined && el.getAttribute("data-fragment-id") === activeFragmentId;
    if (isActive) {
      el.setAttribute("data-current", "fragment");
      el.setAttribute("aria-current", "true");
    } else {
      el.removeAttribute("data-current");
      el.removeAttribute("aria-current");
    }
  }
}

interface RenderedBlockProps {
  readonly format: string;
  readonly source: string;
  readonly renderBlock: UiReactComponentProps["context"]["renderBlock"];
  readonly invoke: UiReactComponentProps["context"]["invoke"];
  readonly compact: boolean;
  readonly onActivate: UiReadingContentProps["onActivate"];
  readonly activeFragmentId?: string | undefined;
}

function RenderedBlock({
  format,
  source,
  renderBlock,
  invoke,
  compact,
  onActivate,
  activeFragmentId,
}: RenderedBlockProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const activationRef = useRef(onActivate);
  useEffect(() => {
    activationRef.current = onActivate;
  }, [onActivate]);
  const interactive = onActivate !== undefined;
  useEffect(() => {
    const controller = new AbortController();
    const options: UiRenderOptions = {
      invoke,
      signal: controller.signal,
      ...(interactive ? { onActivate: (b) => activationRef.current?.(b) } : {}),
    };
    const block = renderBlock(format, source, options);
    if (format === "markdown" && block.tagName === "PRE") {
      block.className = "m-0 whitespace-pre-wrap break-words font-sans text-body text-ink";
    }
    ref.current?.replaceChildren(block);
    return () => {
      controller.abort();
    };
  }, [format, source, renderBlock, interactive, invoke]);
  useEffect(() => {
    syncActiveFragment(ref.current, activeFragmentId);
  }, [activeFragmentId, format, source]);
  return <div ref={ref} className="ui-reading-content reading" data-compact={compact || undefined} />;
}

interface ReadingBodyProps {
  readonly context: UiReactComponentProps["context"];
  readonly format: string;
  readonly source: string;
  readonly compact: boolean;
  readonly onActivate: UiReadingContentProps["onActivate"];
  readonly activeFragmentId?: string | undefined;
  readonly children: ReactNode;
}

function ReadingBody({
  context,
  format,
  source,
  compact,
  onActivate,
  activeFragmentId,
  children,
}: ReadingBodyProps): ReactElement {
  if (children !== undefined && children !== null) return <div className="min-w-0">{children}</div>;
  return (
    <RenderedBlock
      format={format}
      source={source}
      renderBlock={context.renderBlock}
      invoke={context.invoke}
      compact={compact}
      onActivate={onActivate}
      activeFragmentId={activeFragmentId}
    />
  );
}

function TocSidebar({ toc }: { readonly toc: readonly TocItem[] }): ReactElement | null {
  if (!toc.length) return null;
  return (
    <aside
      aria-label={t("table-of-contents")}
      className="hidden wide:order-last wide:block wide:sticky wide:top-4 wide:max-h-[calc(100dvh-10rem)] wide:overflow-y-auto"
    >
      <h3 className="mb-2 mt-0 text-small font-semibold uppercase tracking-wide text-muted">{t("on-this-page")}</h3>
      <ul className="m-0 list-none p-0">
        {toc.map((item) => (
          <li key={item.id}>
            <a
              href={`#${encodeURIComponent(item.id)}`}
              className="text-small text-secondary no-underline hover:text-ink"
            >
              {item.label}
            </a>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function readingToc(context: UiReactComponentProps["context"], input: object): readonly TocItem[] {
  const toc = record(input)?.toc ?? record(context.data)?.toc;
  return parseToc(Array.isArray(toc) ? toc : undefined);
}

const readingProps = (context: UiReactComponentProps["context"], props?: UiReadingContentProps) => {
  const input = props ?? context.props ?? {};
  return {
    source: resolveSource(context, typeof input.source === "string" ? input.source : undefined),
    format: typeof input.format === "string" ? input.format : "markdown",
    compact: input.compact === true,
    toc: readingToc(context, input),
    onActivate: props?.onActivate,
    activeFragmentId: props?.activeFragmentId,
    children: input.children as ReactNode,
  };
};

export default function ReadingContentComponent({
  context,
  props,
}: UiReactComponentProps<UiReadingContentProps>): ReactElement {
  const { toc, children, ...bodyProps } = readingProps(context, props);
  return (
    <div className={cn("ui-reading-layout", toc.length > 0 && "grid grid-cols-1 gap-6 lg:grid-cols-[1fr_14rem]")}>
      <ReadingBody context={context} {...bodyProps}>
        {children}
      </ReadingBody>
      <TocSidebar toc={toc} />
    </div>
  );
}
