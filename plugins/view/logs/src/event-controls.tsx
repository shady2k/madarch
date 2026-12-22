import { useState, type ReactElement } from "react";
import { hashHref, type UiButtonProps, type UiInputProps } from "@madarch/contract-ui";
import type { UiComponentContext, UiPageHeaderProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

const topicOpts = () =>
  [
    ["entity.created", t("topic-created")],
    ["entity.updated", t("topic-updated")],
    ["entity.deleted", t("topic-deleted")],
    ["relation.created", t("topic-relation-created")],
    ["relation.deleted", t("topic-relation-deleted")],
  ] as const;

export function EventHeader({
  ctx,
  embedded,
  onRefresh,
}: {
  ctx: UiComponentContext;
  embedded: boolean;
  onRefresh: () => void;
}): ReactElement {
  const PageHeader = ctx.component<UiPageHeaderProps>("ui.page-header");
  const Button = ctx.component<UiButtonProps>("ui.button");
  const refresh = (
    <Button variant="outline" size="sm" onClick={onRefresh}>
      {t("refresh")}
    </Button>
  );
  if (!embedded)
    return <PageHeader title={t("events-title")} description={t("events-description")} actions={refresh} />;
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <a href={hashHref("events")} className="text-small text-ink underline-offset-2 hover:underline">
        {t("all-events")}
      </a>
      {refresh}
    </div>
  );
}

function TopicButtons({
  ctx,
  topic,
  onTopic,
}: {
  ctx: UiComponentContext;
  topic: string;
  onTopic: (v: string) => void;
}) {
  const Button = ctx.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("filter-topic")}>
      {topicOpts().map(([v, l]) => (
        <Button
          key={v}
          variant={topic === v ? "default" : "outline"}
          size="sm"
          aria-pressed={topic === v}
          onClick={() => {
            onTopic(topic === v ? "" : v);
          }}
        >
          {l}
        </Button>
      ))}
    </div>
  );
}

type ToolbarProps = {
  ctx: UiComponentContext;
  query: string;
  topic: string;
  onQuery: (v: string) => void;
  onTopic: (v: string) => void;
};
function ToolbarInput({ ctx, query, onQuery }: Pick<ToolbarProps, "ctx" | "query" | "onQuery">) {
  const Input = ctx.component<UiInputProps>("ui.input");
  return (
    <Input
      type="search"
      aria-label={t("search-placeholder")}
      placeholder={t("search-placeholder")}
      value={query}
      className="min-w-0 flex-1 sm:max-w-[300px]"
      onChange={(e) => {
        onQuery(e.target.value);
      }}
    />
  );
}
export function EventToolbar({ ctx, query, topic, onQuery, onTopic }: ToolbarProps): ReactElement {
  const Button = ctx.component<UiButtonProps>("ui.button");
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-2 border-b border-line pb-3">
      <div className="flex min-w-0 items-center gap-2">
        <ToolbarInput ctx={ctx} query={query} onQuery={onQuery} />
        <Button
          variant={topic ? "default" : "outline"}
          size="sm"
          className="shrink-0 tabular-nums"
          aria-expanded={open}
          aria-pressed={open || Boolean(topic)}
          onClick={() => {
            setOpen((v) => !v);
          }}
        >
          {topic ? `${t("filters")} · 1` : t("filters")}
        </Button>
      </div>
      {open ? <TopicButtons ctx={ctx} topic={topic} onTopic={onTopic} /> : null}
    </div>
  );
}

export function EventEmpty({
  ctx,
  filtered,
  onReset,
}: {
  ctx: UiComponentContext;
  filtered: boolean;
  onReset: () => void;
}): ReactElement {
  const Button = ctx.component<UiButtonProps>("ui.button");
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 py-8">
      <p className="m-0 text-body font-medium text-ink">
        {filtered ? t("events-no-matches") : t("events-empty-title")}
      </p>
      {filtered ? (
        <Button variant="outline" size="sm" onClick={onReset}>
          {t("reset-filters")}
        </Button>
      ) : (
        <p className="m-0 text-small text-secondary">{t("events-empty")}</p>
      )}
    </div>
  );
}
