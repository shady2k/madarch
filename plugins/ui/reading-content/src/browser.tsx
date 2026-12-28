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

function parseToc(raw: unknown): readonly TocItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const row = record(entry);
    return row && typeof row.id === "string" && typeof row.label === "string" ? [{ id: row.id, label: row.label }] : [];
  });
}

function resolveSource(context: UiReactComponentProps["context"], source: unknown): string {
  const data = record(context.data);
  for (const candidate of [source, data?.content, context.data]) {
    if (typeof candidate === "string") return candidate;
  }
  return "";
}

function RenderedBlock({
  format,
  source,
  renderBlock,
  invoke,
  compact,
  onActivate,
}: {
  format: string;
  source: string;
  renderBlock: UiReactComponentProps["context"]["renderBlock"];
  invoke: UiReactComponentProps["context"]["invoke"];
  compact: boolean;
  onActivate: UiReadingContentProps["onActivate"];
}): ReactElement {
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
      ...(interactive ? { onActivate: (binding) => activationRef.current?.(binding) } : {}),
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

  return <div ref={ref} className="ui-reading-content reading" data-compact={compact || undefined} />;
}

function ReadingBody({
  context,
  format,
  source,
  compact,
  onActivate,
  children,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly format: string;
  readonly source: string;
  readonly compact: boolean;
  readonly onActivate: UiReadingContentProps["onActivate"];
  readonly children: ReactNode;
}): ReactElement {
  if (children !== undefined && children !== null) return <div className="min-w-0">{children}</div>;
  return (
    <RenderedBlock
      format={format}
      source={source}
      renderBlock={context.renderBlock}
      invoke={context.invoke}
      compact={compact}
      onActivate={onActivate}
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

export default function ReadingContentComponent({
  context,
  props,
}: UiReactComponentProps<UiReadingContentProps>): ReactElement {
  const input = props ?? context.props ?? {};
  const source = resolveSource(context, input.source);
  const format = typeof input.format === "string" ? input.format : "markdown";
  const compact = input.compact === true;
  const toc = parseToc(input.toc ?? record(context.data)?.toc);
  return (
    <div className={cn("ui-reading-layout", toc.length > 0 && "grid grid-cols-1 gap-6 lg:grid-cols-[1fr_14rem]")}>
      <ReadingBody context={context} format={format} source={source} compact={compact} onActivate={props?.onActivate}>
        {input.children as ReactNode}
      </ReadingBody>
      <TocSidebar toc={toc} />
    </div>
  );
}
