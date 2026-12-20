import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { text, type UiComponentContext, type UiComponentNode, type UiReactComponentProps } from "@madarch/contract-ui";
import {
  Alert,
  AlertDescription,
  Button,
  InlineGroup,
  Input,
  PageHeader,
  PageTitle,
  Paragraph,
  Stack,
} from "@madarch/ui-primitives";
import { CreateEntityForm } from "./create-form.tsx";
import { buildTableNode, resolveCollection, useCollectionRows, type ResolvedCollection } from "./use-collection.ts";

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

function CollectionHeader({
  label,
  canCreate,
  creating,
  onToggle,
}: {
  readonly label: string;
  readonly canCreate: boolean;
  readonly creating: boolean;
  readonly onToggle: () => void;
}): ReactElement {
  return (
    <PageHeader>
      <InlineGroup gap={3} className="items-center justify-between">
        <PageTitle>{label}</PageTitle>
        {canCreate ? (
          <Button type="button" variant="default" size="default" onClick={onToggle}>
            {creating ? "Скрыть форму" : "Создать"}
          </Button>
        ) : null}
      </InlineGroup>
    </PageHeader>
  );
}

function CollectionContent({
  rows,
  error,
  target,
  context,
}: {
  readonly rows: readonly Record<string, unknown>[] | null;
  readonly error: string | null;
  readonly target: ResolvedCollection;
  readonly context: UiComponentContext;
}): ReactElement {
  if (error) {
    return (
      <Alert variant="problem">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (rows === null) return <Paragraph className="text-small text-muted">Loading…</Paragraph>;
  if (!rows.length) return <Paragraph className="text-small text-muted">This collection is empty.</Paragraph>;
  return <CollectionBody rows={rows} target={target} context={context} />;
}

function CollectionPage({
  context,
  target,
}: {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
}): ReactElement {
  const [creating, setCreating] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const { rows, error } = useCollectionRows(context, target.operation, reloadTick);
  const close = () => {
    setCreating(false);
  };
  return (
    <Stack gap={3} className="ui-collection-view">
      <CollectionHeader
        label={target.metadata.label}
        canCreate={target.canCreate}
        creating={creating}
        onToggle={() => {
          setCreating((v) => !v);
        }}
      />
      {creating && target.canCreate ? (
        <CreateEntityForm
          context={context}
          prefix={target.prefix}
          label={target.metadata.label}
          markdownFields={target.metadata.fields ?? {}}
          onCreated={() => {
            close();
            setReloadTick((n) => n + 1);
          }}
          onCancel={close}
        />
      ) : null}
      <CollectionContent rows={rows} error={error} target={target} context={context} />
    </Stack>
  );
}

export default function CollectionView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveCollection(context), [context]);
  if (!target) {
    return (
      <Alert variant="problem">
        <AlertDescription>This collection is unavailable.</AlertDescription>
      </Alert>
    );
  }
  return <CollectionPage context={context} target={target} />;
}
