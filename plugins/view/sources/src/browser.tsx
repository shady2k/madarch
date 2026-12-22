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

const REPOSITORIES = "repository.list";
const DOCUMENTS = "document.list";

interface Source {
  readonly id: string;
  readonly title: string;
  readonly reference?: string;
}

function documentPath(row: Record<string, unknown>): unknown {
  return row.path;
}

function repositoryRevision(row: Record<string, unknown>): unknown {
  return row.default_branch ?? row.tree_snapshot;
}

function parseSources(raw: unknown, documents: boolean): readonly Source[] | null {
  const items: unknown = record(raw)?.items ?? raw;
  if (!Array.isArray(items)) return null;
  const selectReference = documents ? documentPath : repositoryRevision;
  return items.flatMap((item) => {
    const row = record(item);
    if (!row || typeof row.id !== "string") return [];
    const title = row.name ?? row.title;
    if (typeof title !== "string") return [];
    const reference = selectReference(row);
    if (documents && typeof reference !== "string") return [];
    return [{ id: row.id, title, ...(typeof reference === "string" ? { reference } : {}) }];
  });
}

function useSources(context: UiComponentContext, operation: string) {
  const enabled = context.operations.some(({ name }) => name === operation);
  const [sources, setSources] = useState<readonly Source[] | null>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void context
      .invoke(operation, {}, signal)
      .then(
        (result) => parseSources(result, operation === DOCUMENTS),
        () => null,
      )
      .then((result) => {
        if (!signal.aborted) setSources(result);
      });
    return () => {
      controller.abort();
    };
  }, [context, enabled, operation]);
  return { enabled, sources };
}

function SourceList({
  context,
  operation,
  entries,
  query,
}: {
  readonly context: UiComponentContext;
  readonly operation: string;
  readonly entries: ReturnType<typeof useSources>;
  readonly query: string;
}): ReactElement | null {
  const Card = context.component("ui.card");
  const Skeleton = context.component("ui.skeleton");
  if (!entries.enabled) return null;
  if (entries.sources === undefined) return <Skeleton label={t("loading")} />;
  if (entries.sources === null) return <p role="status">{t("unavailable")}</p>;
  if (!entries.sources.length) return <p>{operation === DOCUMENTS ? t("no-documents") : t("empty")}</p>;
  const matches = entries.sources.filter(({ title, reference }) =>
    [title, reference].some((value) => value?.toLowerCase().includes(query)),
  );
  if (!matches.length) return <p role="status">{t("no-match")}</p>;
  return (
    <div className="grid gap-2">
      {matches.map(({ id, title, reference }) => (
        <Card key={id} title={title} href={hashHref("collection", operation, id)} meta={reference} />
      ))}
    </div>
  );
}

export default function Sources({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Input = context.component<UiInputProps>("ui.input");
  const repositories = useSources(context, REPOSITORIES);
  const documents = useSources(context, DOCUMENTS);
  const [query, setQuery] = useState("");
  const common = { context, query: query.trim().toLowerCase() };
  if (!repositories.enabled && !documents.enabled) {
    return (
      <section>
        <PageHeader title={t("title")} />
        <p role="status">{t("unavailable")}</p>
      </section>
    );
  }
  return (
    <section className="grid gap-3">
      <PageHeader title={t("title")} />
      <Input
        type="search"
        aria-label={t("filter")}
        placeholder={t("filter")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <SourceList {...common} operation={REPOSITORIES} entries={repositories} />
      {documents.enabled ? (
        <h2 className="m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-serif)]">
          {t("documents")}
        </h2>
      ) : null}
      <SourceList {...common} operation={DOCUMENTS} entries={documents} />
    </section>
  );
}
