import { t } from "./messages.ts";
import { useEffect, useRef, type ReactElement } from "react";
import { record, type UiReactComponentProps } from "@madarch/contract-ui";
import { ContentsSidebar, ListItem, PlainList, SmallTitle, TextLink, cn } from "@madarch/ui-primitives";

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

function resolveSource(context: UiReactComponentProps["context"]): string {
  const data = record(context.data);
  for (const candidate of [context.props?.source, data?.content, context.data]) {
    if (typeof candidate === "string") return candidate;
  }
  return "";
}

function RenderedBlock({
  format,
  source,
  renderBlock,
  compact,
}: {
  format: string;
  source: string;
  renderBlock: UiReactComponentProps["context"]["renderBlock"];
  compact: boolean;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(renderBlock(format, source));
  }, [format, source, renderBlock]);

  return (
    <div
      ref={ref}
      className={cn(
        "ui-reading-content reading [&_.reading_p]:my-0",
        compact && "text-small leading-snug [&_.reading]:text-small",
      )}
    />
  );
}

function TocSidebar({ toc }: { readonly toc: readonly TocItem[] }): ReactElement | null {
  if (!toc.length) return null;
  return (
    <ContentsSidebar aria-label={t("table-of-contents")}>
      <SmallTitle className="mb-2 uppercase tracking-wide text-muted">{t("on-this-page")}</SmallTitle>
      <PlainList>
        {toc.map((item) => (
          <ListItem key={item.id}>
            <TextLink href={`#${encodeURIComponent(item.id)}`} className="text-small text-secondary no-underline">
              {item.label}
            </TextLink>
          </ListItem>
        ))}
      </PlainList>
    </ContentsSidebar>
  );
}

export default function ReadingContentComponent({ context }: UiReactComponentProps): ReactElement {
  const source = resolveSource(context);
  const format = typeof context.props?.format === "string" ? context.props.format : "markdown";
  const compact = context.props?.compact === true;
  const toc = parseToc(context.props?.toc ?? record(context.data)?.toc);
  return (
    <div className={cn("ui-reading-layout", toc.length > 0 && "grid grid-cols-1 gap-6 lg:grid-cols-[1fr_14rem]")}>
      <RenderedBlock format={format} source={source} renderBlock={context.renderBlock} compact={compact} />
      <TocSidebar toc={toc} />
    </div>
  );
}
