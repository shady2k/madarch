import { isJsonValue } from "@madarch/contract-object";
import { connectionsListOperation } from "@madarch/contract-fill";
import { useEffect, useState, type ReactElement } from "react";
import {
  objectHrefForOperation,
  record,
  jsonObject,
  type JsonObject,
  type JsonValue,
  staticCollection,
  text,
  type UiCollectionMessageProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiInputProps,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { Connections } from "./connections.tsx";
import { label as tKey, t } from "./messages.ts";

interface SourceSectionConfig {
  readonly operation: string;
  readonly titleField?: string;
  readonly referenceFields?: readonly string[];
  readonly requireReference?: boolean;
  readonly labelKey?: string;
  readonly emptyKey?: string;
}

interface Source {
  readonly id: string;
  readonly title: string;
  readonly reference?: string;
}

const optStr = (v: JsonValue | undefined): string | undefined => (typeof v === "string" && v ? v : undefined);
const strList = (v: JsonValue | undefined): readonly string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const firstStr = (row: JsonObject, keys: readonly string[]) =>
  keys.map((k) => row[k]).find((v): v is string => typeof v === "string");

function readSection(row: JsonObject | undefined): SourceSectionConfig | undefined {
  const operation = optStr(row?.operation);
  if (!row || !operation) return undefined;
  const [titleField, labelKey, emptyKey] = [optStr(row.titleField), optStr(row.labelKey), optStr(row.emptyKey)];
  return {
    operation,
    ...(titleField ? { titleField } : {}),
    referenceFields: strList(row.referenceFields),
    ...(row.requireReference === true ? { requireReference: true } : {}),
    ...(labelKey ? { labelKey } : {}),
    ...(emptyKey ? { emptyKey } : {}),
  };
}

function readSections(raw: object | undefined): readonly SourceSectionConfig[] {
  const sections = record(raw)?.sections;
  return Array.isArray(sections)
    ? sections.flatMap((entry) => readSection(isJsonValue(entry) ? jsonObject(entry) : undefined) ?? [])
    : [];
}

function parseSources(
  items: readonly JsonValue[],
  section: SourceSectionConfig,
  titleField?: string,
): readonly Source[] | null {
  const refKeys = section.referenceFields ?? [];
  return items.flatMap((item) => {
    const row = jsonObject(item);
    if (!row || typeof row.id !== "string") return [];
    const title = titleField ? row[titleField] : firstStr(row, ["title", "name"]);
    if (typeof title !== "string") return [];
    const reference = firstStr(row, refKeys);
    if (section.requireReference && reference === undefined) return [];
    return [{ id: row.id, title, ...(reference !== undefined ? { reference } : {}) }];
  });
}

function useSources(context: UiComponentContext, section: SourceSectionConfig) {
  const descriptor = context.operations.find(({ name }) => name === section.operation);
  const titleField = section.titleField ?? descriptor?.collection?.titleField;
  const refKey = (section.referenceFields ?? []).join("\0");
  const [sources, setSources] = useState<readonly Source[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([context.signal, controller.signal]);
    void context
      .invoke(section.operation, {}, signal)
      .then(
        (res) => {
          const items = record(res)?.items ?? res;
          return Array.isArray(items)
            ? parseSources(
                items.filter((item) => isJsonValue(item)),
                section,
                titleField,
              )
            : null;
        },
        () => null,
      )
      .then((res) => {
        if (!signal.aborted) setSources(res);
      });
    return () => {
      controller.abort();
    };
  }, [context, section.operation, section.requireReference, titleField, refKey]);
  return sources;
}

type ListProps = {
  readonly context: UiComponentContext;
  readonly section: SourceSectionConfig;
  readonly sources: readonly Source[] | null | undefined;
  readonly query: string;
};

function SourceList({ context, section, sources, query }: ListProps): ReactElement {
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  if (sources === undefined) return <PageLoading label={t("loading")} variant="strip" />;
  if (sources === null) return <Message kind="message" text={t("unavailable")} />;
  if (!sources.length) return <p>{section.emptyKey ? tKey(section.emptyKey) : t("empty")}</p>;
  const matches = sources.filter(({ title, reference }) =>
    [title, reference].some((v) => v?.toLowerCase().includes(query)),
  );
  if (!matches.length) return <Message kind="filter" text={t("no-match")} />;
  const rows = matches.map(({ id, title, reference }) => ({ id, title, reference: reference ?? "" }));
  return (
    <Collection
      {...staticCollection({ entityKind: "page", id: section.operation }, rows, [{ key: "title", label: t("title") }])}
      rowControls={(row) => {
        const href = objectHrefForOperation(context.operations, section.operation, text(row.id));
        return { ...(href ? { href } : {}), subtitle: text(row.reference) };
      }}
    />
  );
}

function SourceSection(p: Omit<ListProps, "sources">): ReactElement {
  const sources = useSources(p.context, p.section);
  const PageHeader = p.context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <>
      {p.section.labelKey && <PageHeader variant="section" title={tKey(p.section.labelKey)} />}
      <SourceList {...p} sources={sources} />
    </>
  );
}

function CatalogSources({ context, props }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Message = context.component<UiCollectionMessageProps>("ui.collection-message");
  const Input = context.component<UiInputProps>("ui.input");
  const [query, setQuery] = useState("");
  const enabled = readSections(props ?? context.props).filter((s) =>
    context.operations.some(({ name }) => name === s.operation),
  );
  if (!enabled.length) {
    return (
      <section>
        <PageHeader title={t("title")} />
        <Message kind="message" text={t("unavailable")} />
      </section>
    );
  }
  const needle = query.trim().toLowerCase();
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
      {enabled.map((section) => (
        <SourceSection key={section.operation} context={context} section={section} query={needle} />
      ))}
    </section>
  );
}

export default function Sources(props: UiReactComponentProps): ReactElement {
  const { context } = props;
  if (!context.operations.some(({ name }) => name === connectionsListOperation.name))
    return <CatalogSources {...props} />;
  return <Connections context={context} />;
}
