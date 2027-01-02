import { useState, type ReactElement, type ReactNode } from "react";
import {
  cn,
  type UiNavigationProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
  type UiReadingContentProps,
  type UiReadingPageProps,
  type UiReadingRecord,
  type UiReadingRouteItem,
  type UiReadingRouteProps,
} from "@madarch/contract-ui";

const str = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

function recordsOf(raw: UiReadingPageProps): readonly UiReadingRecord[] {
  return raw.records ?? [];
}

function routeOf(raw: UiReadingPageProps): readonly UiReadingRouteItem[] {
  return raw.route ?? raw.routes ?? [];
}

function hasReadingContent(raw: UiReadingPageProps): boolean {
  return typeof raw.source === "string" || raw.children !== undefined || raw.toc !== undefined;
}

function readingContentProps(raw: UiReadingPageProps): UiReadingContentProps {
  return {
    source: raw.source ?? "",
    format: raw.format ?? "markdown",
    ...(raw.toc ? { toc: raw.toc } : {}),
    ...(raw.compact === undefined ? {} : { compact: raw.compact }),
    ...(raw.onActivate ? { onActivate: raw.onActivate } : {}),
  };
}

function readingContent(
  raw: UiReadingPageProps,
  context: UiReactComponentProps<UiReadingPageProps>["context"],
): ReactElement | null {
  if (!hasReadingContent(raw)) return null;
  const Content = context.component<UiReadingContentProps>("ui.reading-content");
  if (typeof raw.source === "string") return <Content {...readingContentProps(raw)} />;
  return <Content {...readingContentProps(raw)}>{(raw.children ?? null) as ReactNode}</Content>;
}

function recordTitle(record: UiReadingRecord): string {
  return str(record.title) ?? str(record.label) ?? record.id;
}

function hasRecordContent(record: UiReadingRecord): boolean {
  if (str(record.source) !== undefined) return true;
  if (record.content !== undefined) return true;
  return Boolean(record.toc && record.toc.length > 0);
}

function recordContentProps(record: UiReadingRecord, raw: UiReadingPageProps): UiReadingContentProps {
  return {
    source: str(record.source) ?? "",
    format: record.format ?? raw.format ?? "markdown",
    ...(record.toc ? { toc: record.toc } : {}),
  };
}

function recordContent(
  record: UiReadingRecord,
  raw: UiReadingPageProps,
  context: UiReactComponentProps<UiReadingPageProps>["context"],
): ReactNode {
  if (!hasRecordContent(record)) return null;
  const Content = context.component<UiReadingContentProps>("ui.reading-content");
  if (str(record.source)) return <Content {...recordContentProps(record, raw)} />;
  return <Content {...recordContentProps(record, raw)}>{(record.content ?? null) as ReactNode}</Content>;
}

function RecordDetail({
  context,
  record,
  raw,
}: {
  readonly context: UiReactComponentProps<UiReadingPageProps>["context"];
  readonly record: UiReadingRecord;
  readonly raw: UiReadingPageProps;
}): ReactElement {
  const Card = context.component("ui.card");
  const description = str(record.context);
  return (
    <div data-open-record={record.id} className="ui-reading-page-record min-w-0">
      <Card
        variant="ruled"
        title={recordTitle(record)}
        {...(description ? { description } : {})}
        content={recordContent(record, raw, context)}
      />
    </div>
  );
}

function RecordList({
  context,
  records,
  openId,
  onOpen,
}: {
  readonly context: UiReactComponentProps<UiReadingPageProps>["context"];
  readonly records: readonly UiReadingRecord[];
  readonly openId: string | undefined;
  readonly onOpen: (id: string) => void;
}): ReactElement | null {
  if (!records.length) return null;
  const Navigation = context.component<UiNavigationProps>("ui.navigation");
  return (
    <div data-testid="reading-page-records" className="ui-reading-page-records flex min-w-0 flex-col gap-1">
      {records.map((record) => (
        <Navigation
          key={record.id}
          text={str(record.title) ?? str(record.label) ?? record.id}
          active={record.id === openId}
          {...(str(record.href) ? { href: record.href } : {})}
          onClick={() => {
            onOpen(record.id);
          }}
        />
      ))}
    </div>
  );
}

function useOpenRecord(raw: UiReadingPageProps, records: readonly UiReadingRecord[]) {
  const [localOpen, setLocalOpen] = useState<string | undefined>(raw.defaultOpenRecordId);
  const openId = raw.openRecordId !== undefined ? raw.openRecordId : localOpen;
  const openRecord = (id: string): void => {
    if (raw.openRecordId === undefined) setLocalOpen(id);
    raw.onOpenRecordChange?.(id);
  };
  const open = records.find((record) => record.id === openId);
  return { openId, open, openRecord };
}

function pageTestId(raw: UiReadingPageProps): string {
  return str(raw.testId) ?? str(raw["data-testid"]) ?? "reading-page";
}

export default function ReadingPagePlugin({ context, props }: UiReactComponentProps<UiReadingPageProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiReadingPageProps;
  const records = recordsOf(raw);
  const { openId, open, openRecord } = useOpenRecord(raw, records);
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const routes = routeOf(raw);
  const title = str(raw.title) ?? str(raw.name) ?? "";
  const Route = context.component<UiReadingRouteProps>("ui.reading-route");
  const testId = pageTestId(raw);
  return (
    <article data-testid={testId} className={cn("ui-reading-page flex min-w-0 flex-col gap-4", raw.className)}>
      <Header title={title} />
      {routes.length ? <Route items={routes} /> : null}
      <RecordList context={context} records={records} openId={openId} onOpen={openRecord} />
      {open ? <RecordDetail context={context} record={open} raw={raw} /> : null}
      {readingContent(raw, context)}
    </article>
  );
}
