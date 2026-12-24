import { useEffect, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiInputProps,
} from "@madarch/contract-ui";
import { relationLabel, t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import type { RelationEndpointMap } from "./schema-edit.ts";

interface TargetOption {
  readonly value: string;
  readonly label: string;
}

const PAGE_SIZE = 50;

const strOf = (obj: Readonly<Record<string, unknown>> | undefined, key: string): string =>
  typeof obj?.[key] === "string" ? obj[key] : "";

const hasOp = (ctx: UiComponentContext, name: string): boolean => ctx.operations.some((op) => op.name === name);

function labelForTarget(item: Readonly<Record<string, unknown>>, fallbackId: string): string {
  return (
    strOf(item, "title") ||
    strOf(item, "name") ||
    strOf(item, "handle") ||
    strOf(item, "email") ||
    strOf(item, "path") ||
    fallbackId
  );
}

interface TargetState {
  readonly loading: boolean;
  readonly options: readonly TargetOption[];
  readonly total: number;
}

function useTargetOptions(
  context: UiComponentContext,
  targetPrefixes: readonly string[],
  excludeId: string,
  query: string,
  offset: number,
): {
  readonly loading: boolean;
  readonly options: readonly TargetOption[];
  readonly total: number;
  readonly available: boolean;
  readonly searchable: boolean;
} {
  const listable = targetPrefixes.filter((prefix) => hasOp(context, `${prefix}.list`));
  const searchable = listable.some((prefix) => hasOp(context, `${prefix}.search`));
  const key = listable.join(",");
  const trimmedQuery = query.trim();
  const [state, setState] = useState<TargetState>({
    loading: listable.length > 0,
    options: [],
    total: 0,
  });

  useEffect(() => {
    if (!key) {
      setState({ loading: false, options: [], total: 0 });
      return;
    }
    const ctrl = new AbortController();
    const abort = () => {
      ctrl.abort();
    };
    context.signal.addEventListener("abort", abort, { once: true });
    setState((prev) => ({ ...prev, loading: true }));
    const prefixes = key.split(",");
    void Promise.all(
      prefixes.map(async (prefix) => {
        const useSearch = trimmedQuery.length > 0 && hasOp(context, `${prefix}.search`);
        const rawRes = useSearch
          ? await context.invoke(`${prefix}.search`, { query: trimmedQuery, offset, limit: PAGE_SIZE }, ctrl.signal)
          : await context.invoke(`${prefix}.list`, { offset, limit: PAGE_SIZE }, ctrl.signal);
        const res = record(rawRes);
        const items = Array.isArray(res?.items) ? res.items : [];
        const total = typeof res?.total === "number" && Number.isFinite(res.total) ? res.total : items.length;
        const out: TargetOption[] = [];
        for (const raw of items) {
          const item = record(raw);
          const id = strOf(item, "id");
          if (!id || id === excludeId) continue;
          out.push({ value: id, label: labelForTarget(item ?? {}, id) });
        }
        return { out, total };
      }),
    ).then(
      (groups) => {
        if (!ctrl.signal.aborted) {
          setState({
            loading: false,
            options: groups.flatMap((g) => g.out),
            total: groups.reduce((max, g) => Math.max(max, g.total), 0),
          });
        }
      },
      () => {
        if (!ctrl.signal.aborted) setState({ loading: false, options: [], total: 0 });
      },
    );
    return () => {
      ctrl.abort();
      context.signal.removeEventListener("abort", abort);
    };
  }, [context, key, excludeId, trimmedQuery, offset]);

  return {
    loading: state.loading,
    options: state.options,
    total: state.total,
    available: listable.length > 0,
    searchable,
  };
}

function useLinkAction(p: {
  readonly context: UiComponentContext;
  readonly prefix: string;
  readonly entityId: string;
  readonly onLinked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const link = async (relType: string, targetId: string) => {
    if (!relType || !targetId.trim() || busy) return;
    setBusy(true);
    setError(null);
    const input = { relationType: relType, fromId: p.entityId, toId: targetId.trim(), requestId: createRequestId() };
    const outcome = await invokeFormWrite(() => p.context.invoke(`${p.prefix}.relation.link`, input, p.context.signal));
    setBusy(false);
    if (outcome === "committed") p.onLinked();
    else setError(t("relation-failed"));
  };
  return { busy, error, link };
}

function AddRelationBox(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly prefix: string;
  readonly entityId: string;
  readonly types: readonly string[];
  readonly endpoints: RelationEndpointMap;
  readonly onLinked: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [relType, setRelType] = useState(p.types[0] ?? "");
  const [targetId, setTargetId] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const { busy, error, link } = useLinkAction(p);
  const activeRelType = p.types.includes(relType) ? relType : (p.types[0] ?? "");
  const targetPrefixes = p.endpoints[activeRelType]?.[1] ?? [];
  const targets = useTargetOptions(p.context, targetPrefixes, p.entityId, query, offset);
  const hasPrev = offset > 0;
  const hasNext = offset + PAGE_SIZE < targets.total;
  const selectedTarget =
    targets.available && targets.options.length > 0
      ? targets.options.some((opt) => opt.value === targetId)
        ? targetId
        : (targets.options[0]?.value ?? "")
      : targetId || query.trim();
  const [Choice, Input, Button, Alert] = [
    p.context.component<UiChoiceMenuProps>("ui.choice-menu"),
    p.context.component<UiInputProps>("ui.input"),
    p.context.component<UiButtonProps>("ui.button"),
    p.context.component<UiAlertProps>("ui.alert"),
  ];
  const ownerSource = p.loaded.binding.collection.locales
    ? { namespace: `entity.${p.loaded.binding.owner}`, locales: p.loaded.binding.collection.locales }
    : undefined;
  const sources = new Map(p.types.map((v) => [`rel-${encodeURIComponent(v)}:forward`, ownerSource]));
  const opts = p.types.map((v) => ({ value: v, label: relationLabel(v, "forward", sources) }));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {error ? <Alert variant="problem">{error}</Alert> : null}
      <Choice
        label={t("relation-type")}
        value={activeRelType}
        options={opts}
        onChange={(next) => {
          setRelType(next);
          setTargetId("");
          setQuery("");
          setOffset(0);
        }}
      />
      {targets.available ? (
        <>
          <Input
            type="text"
            value={query}
            placeholder={targets.searchable ? t("target-search") : t("target-id")}
            onChange={(e) => {
              setQuery(e.target.value);
              setTargetId("");
              setOffset(0);
            }}
          />
          {targets.options.length > 0 ? (
            <Choice label={t("target-id")} value={selectedTarget} options={targets.options} onChange={setTargetId} />
          ) : null}
          {hasPrev || hasNext ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={targets.loading || !hasPrev}
                onClick={() => {
                  setOffset((prev) => Math.max(0, prev - PAGE_SIZE));
                  setTargetId("");
                }}
              >
                {t("page-prev")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={targets.loading || !hasNext}
                onClick={() => {
                  setOffset((prev) => prev + PAGE_SIZE);
                  setTargetId("");
                }}
              >
                {t("page-next")}
              </Button>
            </>
          ) : null}
        </>
      ) : (
        <Input
          type="text"
          value={targetId}
          placeholder={t("target-id")}
          onChange={(e) => {
            setTargetId(e.target.value);
          }}
        />
      )}
      <Button
        type="button"
        size="sm"
        disabled={busy || targets.loading || !selectedTarget.trim()}
        onClick={() => void link(activeRelType, selectedTarget)}
      >
        {t("add-relation")}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={p.onCancel}>
        {t("cancel")}
      </Button>
    </div>
  );
}

export function AddRelationControls(p: {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly types: readonly string[];
  readonly endpoints: RelationEndpointMap;
  readonly onChanged: () => void;
}): ReactElement {
  const [adding, setAdding] = useState(false);
  if (!adding) {
    const Button = p.context.component<UiButtonProps>("ui.button");
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        fit
        onClick={() => {
          setAdding(true);
        }}
      >
        {t("add-relation")}
      </Button>
    );
  }
  return (
    <AddRelationBox
      context={p.context}
      loaded={p.loaded}
      prefix={p.loaded.prefix}
      entityId={p.loaded.model.ref.id}
      types={p.types}
      endpoints={p.endpoints}
      onCancel={() => {
        setAdding(false);
      }}
      onLinked={() => {
        setAdding(false);
        p.onChanged();
      }}
    />
  );
}
