import type { ReactElement } from "react";
import {
  cn,
  type UiComponentContext,
  type UiInlineContentProps,
  type UiReactComponentProps,
  type UiTypeAuthoringFillTip,
  type UiTypeAuthoringGuideProps,
  type UiTypeAuthoringSource,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const SECTION_TITLE_CLASS =
  "m-0 font-sans text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [overflow-wrap:anywhere]";

const safeHref = (href: string | undefined): string | undefined => {
  if (!href) return undefined;
  const trimmed = href.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : undefined;
};

function RichInlineText({
  context,
  text,
}: {
  readonly context: UiComponentContext;
  readonly text: string;
}): ReactElement {
  const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
  return <InlineContent source={text} inline />;
}

function FillSection({
  title,
  items,
}: {
  readonly title: string;
  readonly items: readonly UiTypeAuthoringFillTip[];
}): ReactElement {
  return (
    <div className="grid gap-[10px]" data-testid="type-authoring-fill">
      <h2 className={SECTION_TITLE_CLASS}>{title}</h2>
      <dl className="m-0 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 border-b border-[var(--border-subtle)] min-[700px]:grid-cols-[max-content_minmax(0,1fr)]">
        {items.map((item, index) => (
          <div
            key={item.id ?? `${item.label}-${String(index)}`}
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 border-t border-[var(--border-subtle)] py-[6px] [overflow-wrap:anywhere] min-[700px]:col-span-2 min-[700px]:grid-cols-subgrid min-[700px]:py-[9px]"
          >
            <dt className="text-small text-secondary">{item.label}</dt>
            <dd className="m-0 text-body text-ink">{item.description}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function AvoidSection({
  context,
  title,
  items,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly items: readonly string[];
}): ReactElement {
  return (
    <div data-testid="type-authoring-avoid">
      <h3 className="m-0 font-sans text-[15px] font-semibold leading-[1.4] text-ink">{title}</h3>
      <ul className="m-0 mt-[7px] grid list-disc gap-[4px] py-0 pl-[20px] pr-0">
        {items.map((item, index) => (
          <li key={`avoid-${String(index)}`} className="m-0 p-0 marker:text-[var(--facet-risk)]">
            <RichInlineText context={context} text={item} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function ExampleSection({
  context,
  title,
  text,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly text: string;
}): ReactElement {
  return (
    <figure
      className="m-0 block min-h-0 border-l-[3px] border-[var(--facet-code)] bg-[var(--surface-soft)] px-[14px] py-[10px] min-[700px]:px-[18px] min-[700px]:py-[14px]"
      data-testid="type-authoring-example"
    >
      <figcaption className="m-0 mb-[5px] block p-0 text-left font-sans text-[13px] font-semibold leading-[1.4] text-[var(--facet-code)]">
        {title}
      </figcaption>
      <blockquote className="m-0 border-0 p-0 font-serif text-[15px] leading-[1.4] min-[700px]:text-[16px] min-[700px]:leading-[1.45]">
        <RichInlineText context={context} text={text} />
      </blockquote>
    </figure>
  );
}

function SourceEntry({ source }: { readonly source: UiTypeAuthoringSource }): ReactElement {
  const href = safeHref(source.href);
  return (
    <div className="grid gap-[2px] min-[700px]:gap-[4px]">
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="w-fit font-semibold text-ink underline decoration-[var(--link-underline)] underline-offset-[3px] [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text)]"
        >
          <span>{`${source.title} ↗`}</span>
        </a>
      ) : (
        <span className="font-semibold text-ink [overflow-wrap:anywhere]">{source.title}</span>
      )}
      {source.description ? (
        <p className="m-0 my-[2px] text-[13px] text-secondary min-[700px]:my-[4px] min-[700px]:text-body">
          {source.description}
        </p>
      ) : null}
      {source.note ? <small className="font-sans text-[13px] leading-[1.4] text-muted">{source.note}</small> : null}
    </div>
  );
}

function SourcesSection({
  title,
  items,
  testId,
}: {
  readonly title: string;
  readonly items: readonly UiTypeAuthoringSource[];
  readonly testId: string;
}): ReactElement {
  return (
    <footer
      className="grid gap-[6px] border-t border-[var(--border)] pt-[12px] min-[700px]:gap-[10px] min-[700px]:pt-[18px]"
      data-testid={testId}
    >
      <h2 className={SECTION_TITLE_CLASS}>{title}</h2>
      <div className="grid gap-[10px]">
        {items.map((source, index) => (
          <SourceEntry key={source.id ?? `${source.title}-${String(index)}`} source={source} />
        ))}
      </div>
    </footer>
  );
}

export default function TypeAuthoringGuidePlugin({
  context,
  props,
}: UiReactComponentProps<UiTypeAuthoringGuideProps>): ReactElement | null {
  const raw = (props ?? context.props ?? {}) as UiTypeAuthoringGuideProps;
  const fillTips = (raw.fillTips ?? []).filter((item) => item.label.trim() && item.description.trim());
  const avoid = (raw.avoid ?? []).filter((item) => item.trim());
  const example = typeof raw.example === "string" && raw.example.trim() ? raw.example.trim() : undefined;
  const sources = (raw.sources ?? []).filter((item) => item.title.trim());

  if (!fillTips.length && !avoid.length && !example && !sources.length) return null;

  const testId = raw.testId ?? raw["data-testid"] ?? "type-authoring-guide";
  const sourcesTestId = raw.sourcesTestId ?? "type-authoring-sources";
  return (
    <section
      data-testid={testId}
      className={cn(
        "ui-type-authoring-guide grid w-full max-w-[860px] grid-cols-[minmax(0,1fr)] gap-[20px] font-sans text-body leading-[1.5] text-ink [overflow-wrap:anywhere] min-[700px]:gap-[24px]",
        raw.className,
      )}
    >
      {fillTips.length ? <FillSection title={raw.fillTitle ?? t("fill-title")} items={fillTips} /> : null}
      {avoid.length ? <AvoidSection context={context} title={raw.avoidTitle ?? t("avoid-title")} items={avoid} /> : null}
      {example ? (
        <ExampleSection context={context} title={raw.exampleTitle ?? t("example-title")} text={example} />
      ) : null}
      {sources.length ? (
        <SourcesSection title={raw.sourcesTitle ?? t("sources-title")} items={sources} testId={sourcesTestId} />
      ) : null}
    </section>
  );
}
