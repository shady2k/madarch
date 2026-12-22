import { t } from "./messages.ts";
import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  record,
  text,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiInputProps,
} from "@madarch/contract-ui";

interface CandidateOption {
  readonly id: string;
  readonly title: string;
  readonly label: string;
}

function candidateFields(context: UiComponentContext, listOp: string) {
  const col = context.operations.find(({ name }) => name === listOp)?.collection;
  if (!col) return { idField: "id", titleField: undefined };
  const detail = col.detail;
  return { idField: detail?.idField ?? "id", titleField: detail?.titleField ?? col.titleField ?? col.columns[0] };
}

function parseCandidates(context: UiComponentContext, listOp: string, rows: readonly unknown[]): CandidateOption[] {
  const { idField, titleField } = candidateFields(context, listOp);
  const raw = rows.flatMap((item) => {
    const row = record(item);
    const id = row?.[idField];
    if (typeof id !== "string") return [];
    const title = text((titleField ? row?.[titleField] : undefined) ?? id);
    return [{ id, title }];
  });
  const counts = new Map<string, number>();
  for (const item of raw) counts.set(item.title, (counts.get(item.title) ?? 0) + 1);
  return raw.map((item) => ({
    ...item,
    label: (counts.get(item.title) ?? 0) > 1 ? `${item.title} (${item.id})` : item.title,
  }));
}

export function useTargetCandidates(context: UiComponentContext, listOp: string): readonly CandidateOption[] {
  const [loaded, setLoaded] = useState<{ readonly listOp: string; readonly items: readonly CandidateOption[] }>({
    listOp: "",
    items: [],
  });
  useEffect(() => {
    if (!listOp) return;
    let active = true;
    void context
      .invoke(listOp, {}, context.signal)
      .then((res) => {
        const rows = record(res)?.items ?? res;
        if (!active || !Array.isArray(rows)) return;
        setLoaded({ listOp, items: parseCandidates(context, listOp, rows) });
      })
      .catch(() => {
        if (active) setLoaded({ listOp, items: [] });
      });
    return () => {
      active = false;
    };
  }, [context, listOp]);
  return loaded.listOp === listOp ? loaded.items : [];
}

interface PickerProps {
  readonly context: UiComponentContext;
  readonly colOptions: readonly { readonly value: string; readonly label: string }[];
  readonly targetCol: string;
  readonly candidates: readonly CandidateOption[];
  readonly targetId: string;
  readonly onCol: (next: string) => void;
  readonly onTarget: (next: string) => void;
}

function TargetMenus({
  context,
  colOptions,
  targetCol,
  candidates,
  targetId,
  onCol,
  onTarget,
}: PickerProps): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const itemOptions = candidates.map((c) => ({ value: c.id, label: c.label }));
  return (
    <div className="flex min-w-0 w-full max-w-full flex-wrap items-center gap-2">
      {colOptions.length ? (
        <ChoiceMenu
          label={t("collection")}
          value={targetCol}
          options={colOptions}
          onChange={onCol}
          className="w-full max-w-full sm:w-48"
        />
      ) : null}
      {itemOptions.length ? (
        <ChoiceMenu
          label={t("object")}
          value={targetId}
          options={itemOptions}
          onChange={onTarget}
          className="w-full max-w-full sm:min-w-[12rem] sm:flex-1"
        />
      ) : null}
    </div>
  );
}

function ManualIdField({ context, targetId, onTarget }: Pick<PickerProps, "context" | "targetId" | "onTarget">) {
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  const Disclosure = context.component("ui.disclosure");
  return (
    <Disclosure label={t("enter-id-manually")}>
      <FieldLabel stacked small muted className="min-w-0 w-full max-w-full [overflow-wrap:anywhere]">
        {t("target-object-id")}
        <Input
          value={targetId}
          className="w-full max-w-full min-w-0"
          onChange={(e) => {
            onTarget(e.target.value);
          }}
          placeholder={t("entity-id")}
        />
      </FieldLabel>
    </Disclosure>
  );
}

export function TargetPicker(props: PickerProps): ReactElement {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      needle
        ? props.candidates.filter((c) => c.title.toLowerCase().includes(needle) || c.id.toLowerCase().includes(needle))
        : props.candidates,
    [props.candidates, needle],
  );
  const Input = props.context.component<UiInputProps>("ui.input");
  return (
    <div className="flex min-w-0 w-full max-w-full flex-col gap-2">
      <Input
        type="search"
        value={query}
        className="w-full max-w-full min-w-0"
        aria-label={t("search-target-placeholder")}
        placeholder={t("search-target-placeholder")}
        onChange={(e) => {
          setQuery(e.target.value);
        }}
      />
      <TargetMenus {...props} candidates={filtered} />
      {needle && !filtered.length ? <p className="m-0 text-small text-muted">{t("no-target-matches")}</p> : null}
      <ManualIdField context={props.context} targetId={props.targetId} onTarget={props.onTarget} />
    </div>
  );
}
