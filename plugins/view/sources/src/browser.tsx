import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  type UiComponentContext,
  type UiInputProps,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const OPERATION = "repository.list";
interface Source {
  readonly id: string;
  readonly title: string;
  readonly revision?: string;
}

function parseSources(raw: unknown): readonly Source[] | null {
  const items: unknown = record(raw)?.items ?? raw;
  if (!Array.isArray(items)) return null;
  return items.flatMap((item) => {
    const row = record(item);
    if (!row || typeof row.id !== "string") return [];
    const title = row.name ?? row.title;
    if (typeof title !== "string") return [];
    const revision = row.tree_snapshot ?? row.default_branch;
    return [{ id: row.id, title, ...(typeof revision === "string" ? { revision } : {}) }];
  });
}

function useSources(context: UiComponentContext, enabled: boolean) {
  const [sources, setSources] = useState<readonly Source[] | null>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void context
      .invoke(OPERATION, {}, signal)
      .then(parseSources, () => null)
      .then((result) => {
        if (!signal.aborted) setSources(result);
      });
    return () => {
      controller.abort();
    };
  }, [context, enabled]);
  return sources;
}

function SourcesList({ sources, context }: { sources: readonly Source[]; context: UiComponentContext }): ReactElement {
  const [query, setQuery] = useState("");
  const Card = context.component("ui.card");
  const Input = context.component<UiInputProps>("ui.input");
  const matches = sources.filter(({ title, revision }) =>
    [title, revision].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase())),
  );
  if (!sources.length) return <p>{t("empty")}</p>;
  return (
    <div className="flex flex-col gap-3">
      <Input
        type="search"
        aria-label={t("filter")}
        placeholder={t("filter")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      {matches.length ? (
        matches.map(({ id, title, revision }) => (
          <Card key={id} title={title} href={hashHref("collection", OPERATION, id)} meta={revision} />
        ))
      ) : (
        <p role="status">{t("no-match")}</p>
      )}
    </div>
  );
}

export default function Sources({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Skeleton = context.component("ui.skeleton");
  const enabled = context.operations.some(({ name }) => name === OPERATION);
  const sources = useSources(context, enabled);
  return (
    <section>
      <PageHeader title={t("title")} />
      {!enabled || sources === null ? <p role="status">{t("unavailable")}</p> : null}
      {enabled && sources === undefined ? <Skeleton label={t("loading")} /> : null}
      {sources ? <SourcesList sources={sources} context={context} /> : null}
    </section>
  );
}
