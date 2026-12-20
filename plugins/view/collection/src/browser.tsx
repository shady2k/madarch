import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  record,
  route,
  text,
  type UiComponentContext,
  type UiComponentNode,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { Alert, AlertDescription, Input, PageHeader, PageTitle, Paragraph, Stack } from "@madarch/ui-primitives";

type CollectionPresentation = NonNullable<UiComponentContext["operations"][number]["collection"]>;

interface ResolvedCollection {
  readonly operation: string;
  readonly metadata: CollectionPresentation;
}

function resolveCollection(context: UiComponentContext): ResolvedCollection | undefined {
  const fromProps = typeof context.props?.operation === "string" ? context.props.operation : undefined;
  const opName = fromProps ?? context.route?.[1] ?? route()[1];
  const descriptor = context.operations.find((candidate) => candidate.name === opName);
  return descriptor?.collection ? { operation: descriptor.name, metadata: descriptor.collection } : undefined;
}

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
  renderComponent: UiComponentContext["renderComponent"];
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

function useCollectionRows(context: UiComponentContext, operation: string | undefined) {
  const [rows, setRows] = useState<readonly Record<string, unknown>[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!operation) return;
    let active = true;
    void context
      .invoke(operation, {}, context.signal)
      .then((res) => {
        if (active) setRows(toRows(res));
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to load collection.");
      });
    return () => {
      active = false;
    };
  }, [context, operation]);
  return { rows, error };
}

function buildTableNode(target: ResolvedCollection, matches: readonly Record<string, unknown>[]): UiComponentNode {
  return {
    componentId: "ui.table",
    instanceId: `collection-table-${target.operation}`,
    props: {
      columns: target.metadata.columns,
      rows: matches,
      operation: target.operation,
      ...(target.metadata.detail?.idField ? { idField: target.metadata.detail.idField } : {}),
    },
  };
}

function CollectionBody({
  rows,
  target,
  context,
}: {
  rows: readonly Record<string, unknown>[];
  target: ResolvedCollection;
  context: UiComponentContext;
}): ReactElement {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? rows.filter((row) => text(row).toLowerCase().includes(needle)) : rows;
  }, [rows, query]);
  const tableNode = useMemo(() => buildTableNode(target, matches), [matches, target]);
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
      <TableSlotHost renderComponent={context.renderComponent} node={tableNode} signal={context.signal} />
    </Stack>
  );
}

export default function CollectionView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveCollection(context), [context]);
  const { rows, error } = useCollectionRows(context, target?.operation);
  if (!target) {
    return (
      <Alert variant="problem">
        <AlertDescription>This collection is unavailable.</AlertDescription>
      </Alert>
    );
  }
  return (
    <Stack gap={3} className="ui-collection-view">
      <PageHeader>
        <PageTitle>{target.metadata.label}</PageTitle>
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
        <CollectionBody rows={rows} target={target} context={context} />
      )}
    </Stack>
  );
}
