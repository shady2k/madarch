import type { ReactElement } from "react";
import {
  record,
  type UiBadgeVariant,
  type UiButtonProps,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import {
  FeedDetailSheet,
  FeedMeta,
  formatDay,
  groupByDay,
  useFeedInspect,
  type FeedBadge,
  type FeedItem,
} from "./feed-sheet.tsx";
import { t } from "./messages.ts";

const TITLE_CLASS = "min-w-0 break-words [overflow-wrap:anywhere] text-small font-medium text-ink";
const BADGE_VARIANTS = new Set<UiBadgeVariant>([
  "outline",
  "solid",
  "neutral",
  "arch",
  "code",
  "proc",
  "key",
  "attention",
]);

const optStr = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

function parseBadge(raw: unknown): FeedBadge | undefined {
  const row: Partial<Record<keyof FeedBadge, unknown>> | undefined = record(raw);
  const label = optStr(row?.label);
  if (!row || !label) return undefined;
  const variant =
    typeof row.variant === "string" && BADGE_VARIANTS.has(row.variant as UiBadgeVariant)
      ? (row.variant as UiBadgeVariant)
      : "neutral";
  return { label, variant, ...(row.status === true ? { status: true } : {}) };
}

function parseOptionalFields(row: Readonly<Record<string, unknown>>) {
  const badge = parseBadge(row.badge);
  const [href, tag, actor, raw, meta] = [row.href, row.tag, row.actor, row.raw, row.meta].map(optStr);
  return {
    ...(badge ? { badge } : {}),
    ...(href ? { href } : {}),
    ...(tag ? { tag } : {}),
    ...(actor ? { actor } : {}),
    ...(raw ? { raw } : {}),
    ...(meta ? { meta } : {}),
    ...(row.payload !== undefined ? { payload: row.payload } : {}),
  };
}

function parseItem(raw: unknown): FeedItem | undefined {
  const row = record(raw);
  const [id, title, occurredAt] = [optStr(row?.id), optStr(row?.title), optStr(row?.occurredAt)];
  if (!row || !id || !title || !occurredAt) return undefined;
  return { id, title, occurredAt, ...parseOptionalFields(row) };
}

const readItems = (raw: unknown): readonly FeedItem[] =>
  Array.isArray(raw) ? raw.map(parseItem).filter((item): item is FeedItem => item !== undefined) : [];

function FeedRow({
  context,
  item,
  onInspect,
}: {
  readonly context: UiComponentContext;
  readonly item: FeedItem;
  readonly onInspect: (item: FeedItem, event?: unknown) => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li className="flex min-w-0 flex-col gap-1.5 border-b border-line py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {item.href ? (
          <a
            href={item.href}
            className={`${TITLE_CLASS} max-w-full self-start border-0 no-underline underline-offset-2 hover:underline`}
          >
            {item.title}
          </a>
        ) : (
          <span className={TITLE_CLASS}>{item.title}</span>
        )}
        <FeedMeta context={context} item={item} />
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0 self-start"
        onClick={(event) => {
          onInspect(item, event);
        }}
      >
        {t("details")}
      </Button>
    </li>
  );
}

function readEmptyState(props: Readonly<Record<string, unknown>> | undefined) {
  const filtered = props?.filtered === true;
  const titleKey = filtered ? "noMatchesTitle" : "emptyTitle";
  const onReset = typeof props?.onReset === "function" ? (props.onReset as () => void) : undefined;
  return {
    filtered,
    title: optStr(props?.[titleKey]) ?? t("no-log-entries"),
    description: optStr(props?.emptyDescription),
    onReset,
  };
}

function FeedEmpty({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const state = readEmptyState(context.props);
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 py-8">
      <p className="m-0 text-body font-medium text-ink">{state.title}</p>
      {state.filtered && state.onReset ? (
        <Button variant="outline" size="sm" onClick={state.onReset}>
          {t("reset-filters")}
        </Button>
      ) : state.description ? (
        <p className="m-0 text-small text-secondary">{state.description}</p>
      ) : null}
    </div>
  );
}

function LoadMoreButton({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  const Button = context.component<UiButtonProps>("ui.button");
  const props = context.props;
  const label = optStr(props?.loadMoreLabel);
  const onLoadMore = typeof props?.onLoadMore === "function" ? (props.onLoadMore as () => void) : undefined;
  if (!label || !onLoadMore) return null;
  return (
    <Button variant="outline" className="mt-3 self-start" disabled={props?.loadingMore === true} onClick={onLoadMore}>
      {label}
    </Button>
  );
}

export function FeedView({ context }: UiReactComponentProps): ReactElement {
  const items = readItems(context.props?.feed);
  const sheet = useFeedInspect();
  if (!items.length) return <FeedEmpty context={context} />;
  return (
    <>
      <div className="flex min-w-0 flex-col gap-5">
        {groupByDay(items).map((group) => (
          <section key={group.key} className="flex min-w-0 flex-col">
            <h2 className="m-0 border-b border-line pb-1.5 text-small font-semibold text-secondary">
              {formatDay(group.iso)}
            </h2>
            <ul className="m-0 list-none p-0">
              {group.items.map((item) => (
                <FeedRow key={item.id} context={context} item={item} onInspect={sheet.inspect} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <LoadMoreButton context={context} />
      <FeedDetailSheet context={context} item={sheet.selected} onClose={sheet.close} onCloseAutoFocus={sheet.restore} />
    </>
  );
}
