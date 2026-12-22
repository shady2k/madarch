import { t } from "./messages.ts";
import { useEffect, useState, type ReactElement } from "react";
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
  return rows.flatMap((item) => {
    const row = record(item);
    const id = row?.[idField];
    if (typeof id !== "string") return [];
    return [{ id, label: `${text((titleField ? row?.[titleField] : undefined) ?? id)} (${id})` }];
  });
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

export function TargetPicker(props: PickerProps): ReactElement {
  const FieldLabel = props.context.component<UiFieldLabelProps>("ui.field-label");
  const Input = props.context.component<UiInputProps>("ui.input");
  return (
    <div className="flex min-w-0 w-full max-w-full flex-col gap-2">
      <TargetMenus {...props} />
      <FieldLabel stacked small muted className="min-w-0 w-full max-w-full [overflow-wrap:anywhere]">
        {t("target-object-id")}
        <Input
          value={props.targetId}
          className="w-full max-w-full min-w-0"
          onChange={(e) => {
            props.onTarget(e.target.value);
          }}
          placeholder={t("entity-id")}
        />
      </FieldLabel>
    </div>
  );
}
