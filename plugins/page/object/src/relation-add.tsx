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

const strOf = (obj: Readonly<Record<string, unknown>> | undefined, key: string): string =>
  typeof obj?.[key] === "string" ? obj[key] : "";

const hasListOp = (ctx: UiComponentContext, prefix: string): boolean =>
  ctx.operations.some((op) => op.name === `${prefix}.list`);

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

function useTargetOptions(
  context: UiComponentContext,
  targetPrefixes: readonly string[],
  excludeId: string,
): { readonly loading: boolean; readonly options: readonly TargetOption[]; readonly available: boolean } {
  const listable = targetPrefixes.filter((prefix) => hasListOp(context, prefix));
  const key = listable.join(",");
  const [state, setState] = useState<{ loading: boolean; options: readonly TargetOption[] }>({
    loading: listable.length > 0,
    options: [],
  });

  useEffect(() => {
    if (!key) {
      setState({ loading: false, options: [] });
      return;
    }
    const ctrl = new AbortController();
    const abort = () => {
      ctrl.abort();
    };
    context.signal.addEventListener("abort", abort, { once: true });
    setState((prev) => ({ loading: true, options: prev.options }));
    const prefixes = key.split(",");
    void Promise.all(
      prefixes.map(async (prefix) => {
        const res = record(await context.invoke(`${prefix}.list`, { offset: 0, limit: 50 }, ctrl.signal));
        const items = Array.isArray(res?.items) ? res.items : [];
        const out: TargetOption[] = [];
        for (const raw of items) {
          const item = record(raw);
          const id = strOf(item, "id");
          if (!id || id === excludeId) continue;
          out.push({ value: id, label: labelForTarget(item ?? {}, id) });
        }
        return out;
      }),
    ).then(
      (groups) => {
        if (!ctrl.signal.aborted) setState({ loading: false, options: groups.flat() });
      },
      () => {
        if (!ctrl.signal.aborted) setState({ loading: false, options: [] });
      },
    );
    return () => {
      ctrl.abort();
      context.signal.removeEventListener("abort", abort);
    };
  }, [context, key, excludeId]);

  return { loading: state.loading, options: state.options, available: listable.length > 0 };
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
  const { busy, error, link } = useLinkAction(p);
  const targetPrefixes = p.endpoints[relType]?.[1] ?? [];
  const targets = useTargetOptions(p.context, targetPrefixes, p.entityId);
  const selectedTarget =
    targets.available && targets.options.length > 0
      ? targets.options.some((opt) => opt.value === targetId)
        ? targetId
        : (targets.options[0]?.value ?? "")
      : targetId;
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
        value={relType}
        options={opts}
        onChange={(next) => {
          setRelType(next);
          setTargetId("");
        }}
      />
      {targets.available && targets.options.length > 0 ? (
        <Choice label={t("target-id")} value={selectedTarget} options={targets.options} onChange={setTargetId} />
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
        onClick={() => void link(relType, selectedTarget)}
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
