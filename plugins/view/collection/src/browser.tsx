import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { hashHref, record, text, type CollectionPage, type UiComponentNode } from "@madarch/contract-ui";
import {
  Alert,
  AlertDescription,
  Input,
  ListItem,
  Metadata,
  PageHeader,
  PageTitle,
  Paragraph,
  PlainList,
  Stack,
  TextLink,
} from "@madarch/ui-primitives";

function toRows(value: unknown): Record<string, unknown>[] {
  const items: unknown = record(value)?.items ?? value;
  if (!Array.isArray(items)) throw new Error("The collection operation must return an array or items.");
  return items.map((item: unknown) => record(item) ?? { value: item });
}

function TableSlotHost({
  renderComponent,
  node,
  signal,
}: {
  renderComponent: NonNullable<CollectionPage["renderComponent"]>;
  node: UiComponentNode;
  signal: AbortSignal;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void renderComponent(node, signal).then((el) => {
      if (active && ref.current) ref.current.replaceChildren(el);
    });
    return () => {
      active = false;
    };
  }, [renderComponent, node, signal]);
  return <div ref={ref} />;
}

function FallbackList({
  rows,
  page,
}: {
  rows: readonly Record<string, unknown>[];
  page: CollectionPage;
}): ReactElement {
  const idField = page.metadata.detail?.idField;
  const firstCol = page.metadata.columns[0];
  return (
    <Stack gap={1}>
      <PlainList>
        {rows.map((row, idx) => {
          const id = idField ? row[idField] : undefined;
          const label = firstCol ? text(row[firstCol]) : text(row);
          return (
            <ListItem key={String(idx)}>
              {typeof id === "string" ? (
                <TextLink href={hashHref("collection", page.operation, id)}>{label}</TextLink>
              ) : (
                <Paragraph>{label}</Paragraph>
              )}
            </ListItem>
          );
        })}
      </PlainList>
      <Metadata>{`${String(rows.length)} records`}</Metadata>
    </Stack>
  );
}

function useCollectionRows(page: CollectionPage) {
  const [rows, setRows] = useState<readonly Record<string, unknown>[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void page
      .invoke(page.operation, {}, page.signal)
      .then((res) => {
        if (active) setRows(toRows(res));
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to load collection.");
      });
    return () => {
      active = false;
    };
  }, [page]);
  return { rows, error };
}

function buildTableNode(page: CollectionPage, matches: readonly Record<string, unknown>[]): UiComponentNode {
  return {
    componentId: "ui.table",
    instanceId: `collection-table-${page.operation}`,
    props: {
      columns: page.metadata.columns,
      rows: matches,
      operation: page.operation,
      ...(page.metadata.detail?.idField ? { idField: page.metadata.detail.idField } : {}),
    },
  };
}

function CollectionBody({
  rows,
  page,
}: {
  rows: readonly Record<string, unknown>[];
  page: CollectionPage;
}): ReactElement {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? rows.filter((row) => text(row).toLowerCase().includes(needle)) : rows;
  }, [rows, query]);
  const tableNode = useMemo(() => buildTableNode(page, matches), [matches, page]);
  return (
    <Stack gap={2}>
      <Input
        type="search"
        placeholder="Filter loaded records"
        aria-label="Filter loaded records"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      {page.renderComponent ? (
        <TableSlotHost renderComponent={page.renderComponent} node={tableNode} signal={page.signal} />
      ) : (
        <FallbackList rows={matches} page={page} />
      )}
    </Stack>
  );
}

export default function CollectionView({ page }: { readonly page: CollectionPage }): ReactElement {
  const { rows, error } = useCollectionRows(page);
  return (
    <Stack gap={3} className="ui-collection-view">
      <PageHeader>
        <PageTitle>{page.metadata.label}</PageTitle>
      </PageHeader>
      {error ? (
        <Alert variant="problem">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : rows === null ? (
        <Paragraph className="text-small text-muted">Loading…</Paragraph>
      ) : !rows.length ? (
        <Paragraph className="text-small text-muted">This collection is empty.</Paragraph>
      ) : (
        <CollectionBody rows={rows} page={page} />
      )}
    </Stack>
  );
}
