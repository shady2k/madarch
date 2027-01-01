import { useEffect, useState, type Dispatch, type ReactElement, type SetStateAction } from "react";
import {
  record,
  type UiAlertProps,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiComponentType,
  type UiInputProps,
  type UiRecordPickerItem,
  type UiRecordPickerProps,
} from "@madarch/contract-ui";
import { relationLabel, t } from "./messages.ts";
import type { LoadedObjectModel } from "./model.ts";
import { usePendingWrite, type PendingWriteStore } from "./pending-write.ts";
import type { RelationEndpointMap } from "./schema-edit.ts";

interface TargetOption {
  readonly value: string;
  readonly label: string;
}

interface TargetState {
  readonly loading: boolean;
  readonly options: readonly TargetOption[];
  readonly total: number;
  readonly loadFailed: boolean;
}

export interface TargetOptionsResult extends TargetState {
  readonly available: boolean;
  readonly searchable: boolean;
}

interface TargetQuery {
  readonly query: string;
  readonly excludeId: string;
  readonly offset: number;
}

interface TargetGroup {
  readonly options: readonly TargetOption[];
  readonly total: number;
}

export const PAGE_SIZE = 50;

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

function parseTargetItems(rawItems: readonly unknown[], excludeId: string): TargetOption[] {
  const out: TargetOption[] = [];
  for (const raw of rawItems) {
    const item = record(raw);
    const id = strOf(item, "id");
    if (id && id !== excludeId) out.push({ value: id, label: labelForTarget(item ?? {}, id) });
  }
  return out;
}

function totalOf(res: Readonly<Record<string, unknown>> | undefined, fallback: number): number {
  const rawTotal = res?.total;
  if (typeof rawTotal !== "number") return fallback;
  return Number.isFinite(rawTotal) ? rawTotal : fallback;
}

function findTargetOp(context: UiComponentContext, prefix: string) {
  return (
    context.operations.find((op) => op.entityType === prefix && op.collection !== undefined) ??
    context.operations.find((op) => op.name === `${prefix}.list`)
  );
}

function queryInput(page: { offset: number; limit: number }, type: string, query: string) {
  return query ? { ...page, type, query } : { ...page, type };
}

function queryTargets(context: UiComponentContext, prefix: string, q: TargetQuery, signal: AbortSignal) {
  const page = { offset: q.offset, limit: PAGE_SIZE };
  const source = findTargetOp(context, prefix);
  if (source?.entityType) {
    if (!hasOp(context, "graph.search")) return Promise.reject(new Error("graph.search unavailable"));
    return context.invoke("graph.search", queryInput(page, source.entityType, q.query), signal);
  }
  if (q.query && hasOp(context, `${prefix}.search`)) {
    return context.invoke(`${prefix}.search`, { ...page, query: q.query }, signal);
  }
  if (source) return context.invoke(source.name, page, signal);
  return Promise.reject(new Error("target operation unavailable"));
}

async function fetchPrefixOptions(
  context: UiComponentContext,
  prefix: string,
  q: TargetQuery,
  signal: AbortSignal,
): Promise<TargetGroup> {
  const rawRes = await queryTargets(context, prefix, q, signal);
  const res = record(rawRes);
  const rawItems: readonly unknown[] = Array.isArray(res?.items) ? res.items : [];
  return {
    options: parseTargetItems(rawItems, q.excludeId),
    total: totalOf(res, rawItems.length),
  };
}

async function fetchTargetGroups(
  context: UiComponentContext,
  key: string,
  q: TargetQuery,
  signal: AbortSignal,
): Promise<TargetGroup> {
  const groups = await Promise.all(key.split(",").map((prefix) => fetchPrefixOptions(context, prefix, q, signal)));
  return {
    options: groups.flatMap((group) => group.options),
    total: groups.reduce((max, group) => Math.max(max, group.total), 0),
  };
}

function useTargetEffect(
  context: UiComponentContext,
  key: string,
  excludeId: string,
  query: string,
  offset: number,
  setState: Dispatch<SetStateAction<TargetState>>,
): void {
  useEffect(() => {
    if (!key) {
      setState({ loading: false, options: [], total: 0, loadFailed: false });
      return;
    }
    const ctrl = new AbortController();
    const abort = () => {
      ctrl.abort();
    };
    context.signal.addEventListener("abort", abort, { once: true });
    setState((prev) => ({ ...prev, loading: true, options: [], loadFailed: false }));
    fetchTargetGroups(context, key, { query, excludeId, offset }, ctrl.signal).then(
      (groups) => {
        if (!ctrl.signal.aborted) {
          setState({ loading: false, options: groups.options, total: groups.total, loadFailed: false });
        }
      },
      () => {
        if (!ctrl.signal.aborted) setState({ loading: false, options: [], total: 0, loadFailed: true });
      },
    );
    return () => {
      ctrl.abort();
      context.signal.removeEventListener("abort", abort);
    };
  }, [context, key, excludeId, query, offset, setState]);
}

export function useTargetOptions(
  context: UiComponentContext,
  targetPrefixes: readonly string[],
  excludeId: string,
  query: string,
  offset: number,
): TargetOptionsResult {
  const listable = targetPrefixes.filter((prefix) => {
    const source = findTargetOp(context, prefix);
    if (!source) return false;
    return source.entityType !== undefined ? hasOp(context, "graph.search") : true;
  });
  const searchable = listable.some((prefix) => {
    const source = findTargetOp(context, prefix);
    return (hasOp(context, "graph.search") && source?.entityType !== undefined) || hasOp(context, `${prefix}.search`);
  });
  const key = listable.join(",");
  const trimmedQuery = query.trim();
  const [state, setState] = useState<TargetState>({
    loading: listable.length > 0,
    options: [],
    total: 0,
    loadFailed: false,
  });
  useTargetEffect(context, key, excludeId, trimmedQuery, offset, setState);
  return {
    loading: state.loading,
    options: state.options,
    total: state.total,
    loadFailed: state.loadFailed,
    available: listable.length > 0,
    searchable,
  };
}

interface AddRelationBoxProps {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly entityId: string;
  readonly types: readonly string[];
  readonly endpoints: RelationEndpointMap;
  readonly ordered: readonly string[];
  readonly onLink: (input?: LinkInput) => void;
  readonly error: string | null;
  readonly busy: boolean;
  readonly unknown: boolean;
  readonly onCancel: () => void;
}

interface LinkInput {
  readonly relationType: string;
  readonly toId: string;
  readonly order?: number;
  readonly note?: string;
}

interface RelationDraft {
  readonly relType: string;
  readonly setRelType: Dispatch<SetStateAction<string>>;
  readonly targetId: string;
  readonly setTargetId: Dispatch<SetStateAction<string>>;
  readonly query: string;
  readonly setQuery: Dispatch<SetStateAction<string>>;
  readonly offset: number;
  readonly setOffset: Dispatch<SetStateAction<number>>;
  readonly activeRelType: string;
  readonly targets: TargetOptionsResult;
  readonly selectedTarget: string;
  readonly changeQuery: (value: string) => void;
  readonly changePage: (offset: number) => void;
}

function activeRelTypeOf(types: readonly string[], relType: string): string {
  return types.includes(relType) ? relType : (types[0] ?? "");
}

function selectedTargetOf(targets: TargetOptionsResult, targetId: string, query: string): string {
  if (!targets.available || !targets.options.length) return targetId || query.trim();
  if (targets.options.some((opt) => opt.value === targetId)) return targetId;
  return targets.options[0]?.value ?? "";
}

function useRelationDraft(p: Pick<AddRelationBoxProps, "context" | "entityId" | "types" | "endpoints">): RelationDraft {
  const [relType, setRelType] = useState(p.types[0] ?? "");
  const [targetId, setTargetId] = useState("");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const activeRelType = activeRelTypeOf(p.types, relType);
  const targetPrefixes = p.endpoints[activeRelType]?.[1] ?? [];
  const targets = useTargetOptions(p.context, targetPrefixes, p.entityId, query, offset);
  const selectedTarget = selectedTargetOf(targets, targetId, query);
  const changeQuery = (value: string) => {
    setQuery(value);
    setTargetId("");
    setOffset(0);
  };
  const changePage = (value: number) => {
    setOffset(value);
    setTargetId("");
  };
  return {
    relType,
    setRelType,
    targetId,
    setTargetId,
    query,
    setQuery,
    offset,
    setOffset,
    activeRelType,
    targets,
    selectedTarget,
    changeQuery,
    changePage,
  };
}

function resetTargets(draft: RelationDraft, clearQuery: boolean): void {
  draft.setTargetId("");
  draft.setOffset(0);
  if (clearQuery) draft.setQuery("");
}

function relationOptions(types: readonly string[], loaded: LoadedObjectModel) {
  const ownerSource = loaded.binding.collection.locales
    ? { namespace: `entity.${loaded.binding.owner}`, locales: loaded.binding.collection.locales }
    : undefined;
  const sources = new Map(types.map((value) => [`rel-${encodeURIComponent(value)}:forward`, ownerSource]));
  return types.map((value) => ({ value, label: relationLabel(value, "forward", sources) }));
}

interface TargetFieldProps {
  readonly context: UiComponentContext;
  readonly draft: RelationDraft;
  readonly Picker: UiComponentType<UiRecordPickerProps> | undefined;
  readonly items: readonly UiRecordPickerItem[];
}

function RelationTargetPicker({ p }: { readonly p: TargetFieldProps }): ReactElement | null {
  const Picker = p.Picker;
  if (!Picker) return null;
  return (
    <Picker
      items={p.items}
      selectedId={p.draft.selectedTarget}
      query={p.draft.query}
      onQueryChange={p.draft.changeQuery}
      onSelect={p.draft.setTargetId}
      loading={p.draft.targets.loading}
      searchLabel={t("target-id")}
      searchPlaceholder={p.draft.targets.searchable ? t("target-search") : t("target-id")}
      total={p.draft.targets.total}
      prevLabel={t("page-prev")}
      nextLabel={t("page-next")}
      page={{
        offset: p.draft.offset,
        limit: PAGE_SIZE,
        total: p.draft.targets.total,
        loading: p.draft.targets.loading,
        onPage: p.draft.changePage,
      }}
      testId="relation-picker"
    />
  );
}

function LegacyPageButton(p: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button type="button" variant="outline" size="sm" disabled={p.disabled} onClick={p.onClick}>
      {p.label}
    </Button>
  );
}

function LegacyPager(p: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}): ReactElement | null {
  if (!p.hasPrev && !p.hasNext) return null;
  return (
    <>
      <LegacyPageButton context={p.context} label={t("page-prev")} disabled={p.busy || !p.hasPrev} onClick={p.onPrev} />
      <LegacyPageButton context={p.context} label={t("page-next")} disabled={p.busy || !p.hasNext} onClick={p.onNext} />
    </>
  );
}

function RelationTargetFallback({ p }: { readonly p: TargetFieldProps }): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const targets = p.draft.targets;
  return (
    <>
      <Input
        type="text"
        value={p.draft.query}
        placeholder={targets.searchable ? t("target-search") : t("target-id")}
        onChange={(event) => {
          p.draft.changeQuery(event.target.value);
        }}
      />
      {targets.options.length > 0 ? (
        <Choice
          label={t("target-id")}
          value={p.draft.selectedTarget}
          options={targets.options}
          onChange={p.draft.setTargetId}
        />
      ) : null}
      <LegacyPager
        context={p.context}
        busy={targets.loading}
        hasPrev={p.draft.offset > 0}
        hasNext={p.draft.offset + PAGE_SIZE < targets.total}
        onPrev={() => {
          p.draft.changePage(Math.max(0, p.draft.offset - PAGE_SIZE));
        }}
        onNext={() => {
          p.draft.changePage(p.draft.offset + PAGE_SIZE);
        }}
      />
    </>
  );
}

function RawTargetInput(p: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <Input
      type="text"
      value={p.value}
      placeholder={t("target-id")}
      onChange={(event) => {
        p.onChange(event.target.value);
      }}
    />
  );
}

function RelationTargetField(p: TargetFieldProps): ReactElement {
  if (!p.draft.targets.available) {
    return <RawTargetInput context={p.context} value={p.draft.targetId} onChange={p.draft.setTargetId} />;
  }
  if (p.Picker) return <RelationTargetPicker p={p} />;
  return <RelationTargetFallback p={p} />;
}

function RelationTypeChoice(p: {
  readonly context: UiComponentContext;
  readonly types: readonly string[];
  readonly loaded: LoadedObjectModel;
  readonly draft: RelationDraft;
}): ReactElement {
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  return (
    <Choice
      label={t("relation-type")}
      value={p.draft.activeRelType}
      options={relationOptions(p.types, p.loaded)}
      onChange={(next) => {
        p.draft.setRelType(next);
        resetTargets(p.draft, true);
      }}
    />
  );
}

function AddRelationActions(p: {
  readonly context: UiComponentContext;
  readonly disabled: boolean;
  readonly label: string;
  readonly onAdd: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <>
      <Button type="button" size="sm" disabled={p.disabled} onClick={p.onAdd}>
        {p.label}
      </Button>
      <Button type="button" variant="outline" size="sm" onClick={p.onCancel}>
        {t("cancel")}
      </Button>
    </>
  );
}

function pickerItemsOf(options: readonly TargetOption[]): readonly UiRecordPickerItem[] {
  return options.map((opt) => ({ id: opt.value, label: opt.label }));
}

function OrderedRelationFields(p: {
  readonly context: UiComponentContext;
  readonly order: string;
  readonly note: string;
  readonly setOrder: (value: string) => void;
  readonly setNote: (value: string) => void;
}): ReactElement {
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <>
      <Input
        type="number"
        aria-label={t("relation-order")}
        placeholder={t("relation-order")}
        value={p.order}
        onChange={(event) => {
          p.setOrder(event.target.value);
        }}
      />
      <Input
        type="text"
        aria-label={t("relation-note")}
        placeholder={t("relation-note")}
        value={p.note}
        onChange={(event) => {
          p.setNote(event.target.value);
        }}
      />
    </>
  );
}

function AddRelationBox(p: AddRelationBoxProps): ReactElement {
  const draft = useRelationDraft(p);
  const [order, setOrder] = useState("");
  const [note, setNote] = useState("");
  const ordered = p.ordered.includes(draft.activeRelType);

  const Picker = p.context.hasReactComponent?.("ui.record-picker")
    ? p.context.component<UiRecordPickerProps>("ui.record-picker")
    : undefined;
  const items = pickerItemsOf(draft.targets.options);
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const pending = p.busy || p.unknown;
  const action = linkAction(p, draft, ordered, order, note);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {p.error ? <Alert variant="problem">{p.error}</Alert> : null}
      {p.unknown ? <Alert variant="warning">{t("update-unknown")}</Alert> : null}
      <div className={pending ? "hidden" : "contents"}>
        <RelationTypeChoice context={p.context} types={p.types} loaded={p.loaded} draft={draft} />
        <RelationTargetField context={p.context} draft={draft} Picker={Picker} items={items} />
        {ordered ? (
          <OrderedRelationFields context={p.context} order={order} note={note} setOrder={setOrder} setNote={setNote} />
        ) : null}
      </div>
      <AddRelationActions context={p.context} {...action} onCancel={p.onCancel} />
    </div>
  );
}

function linkAction(p: AddRelationBoxProps, draft: RelationDraft, ordered: boolean, order: string, note: string) {
  const toId = draft.selectedTarget.trim();
  const invalid = invalidLink(draft, ordered, order);
  return {
    disabled: p.busy || (!p.unknown && invalid),
    label: linkSubmitLabel(p.busy, p.unknown),
    onAdd: () => {
      const input = p.unknown
        ? undefined
        : { relationType: draft.activeRelType, toId, ...(ordered ? { order: Number(order), note } : {}) };
      p.onLink(input);
    },
  };
}

function invalidLink(draft: RelationDraft, ordered: boolean, order: string): boolean {
  const invalidOrder = ordered && (!Number.isSafeInteger(Number(order)) || Number(order) < 1);
  return !draft.activeRelType || !draft.selectedTarget.trim() || draft.targets.loading || invalidOrder;
}

function linkSubmitLabel(busy: boolean, unknown: boolean) {
  if (busy) return t("saving");
  return t(unknown ? "retry-save" : "add-relation");
}

function AddRelationTrigger(p: { readonly context: UiComponentContext; readonly onClick: () => void }): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <Button type="button" variant="outline" size="sm" fit onClick={p.onClick}>
      {t("add-relation")}
    </Button>
  );
}

interface AddRelationControlsProps {
  readonly context: UiComponentContext;
  readonly loaded: LoadedObjectModel;
  readonly types: readonly string[];
  readonly endpoints: RelationEndpointMap;
  readonly ordered: readonly string[];
  readonly onChanged: () => void;
  readonly pendingRelations: PendingWriteStore;
}

function useLinkAction(p: AddRelationControlsProps) {
  const { context, loaded } = p;
  const entityId = loaded.model.ref.id;
  const scope = JSON.stringify(["relation.link", loaded.prefix, entityId]);
  const write = usePendingWrite(p.pendingRelations, scope, context);
  const [adding, setAdding] = useState(Boolean(write.pending));
  const [error, setError] = useState<string | null>(null);
  const submit = async (input?: LinkInput) => {
    const outcome = await write.submit(
      input && {
        draft: undefined,
        prepare: () => ({
          type: loaded.prefix,
          action: "relation.link",
          input: { ...input, fromId: entityId },
        }),
      },
    );
    if (!outcome) return;
    setError(outcome === "committed" || outcome === "unknown" ? null : t("relation-failed"));
    if (outcome === "committed") {
      setAdding(false);
      p.onChanged();
    }
  };
  return { ...write, adding, setAdding, error, submit };
}

export function AddRelationControls(p: AddRelationControlsProps): ReactElement {
  const action = useLinkAction(p);
  const open = () => {
    action.setAdding(true);
  };
  const close = () => {
    action.setAdding(false);
  };
  if (!action.adding) return <AddRelationTrigger context={p.context} onClick={open} />;
  return (
    <AddRelationBox
      {...p}
      entityId={p.loaded.model.ref.id}
      error={action.error}
      busy={action.busy}
      unknown={action.unknown}
      onCancel={close}
      onLink={(input) => {
        void action.submit(input);
      }}
    />
  );
}
