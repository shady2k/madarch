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

export function useTargetCandidates(context: UiComponentContext, listOp: string): readonly CandidateOption[] {
  const [items, setItems] = useState<readonly CandidateOption[]>([]);
  useEffect(() => {
    if (!listOp) return;
    let active = true;
    void context
      .invoke(listOp, {}, context.signal)
      .then((res) => {
        const rows = record(res)?.items ?? res;
        if (!active || !Array.isArray(rows)) return;
        const parsed = rows
          .map((item) => record(item))
          .filter((r): r is Record<string, unknown> => typeof r?.id === "string")
          .map((r) => ({ id: String(r.id), label: `${text(r.title ?? r.name ?? r.id)} (${String(r.id)})` }));
        setItems(parsed);
      })
      .catch(() => {
        if (active) setItems([]);
      });
    return () => {
      active = false;
    };
  }, [context, listOp]);
  return items;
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

export function TargetPicker({
  context,
  colOptions,
  targetCol,
  candidates,
  targetId,
  onCol,
  onTarget,
}: PickerProps): ReactElement {
  const ChoiceMenu = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  const itemOptions = candidates.map((c) => ({ value: c.id, label: c.label }));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {colOptions.length ? (
          <ChoiceMenu label={t("collection")} value={targetCol} options={colOptions} onChange={onCol} />
        ) : null}
        {itemOptions.length ? (
          <ChoiceMenu label={t("object")} value={targetId} options={itemOptions} onChange={onTarget} />
        ) : null}
      </div>
      <FieldLabel stacked small muted>
        {t("target-object-id")}
        <Input
          value={targetId}
          onChange={(e) => {
            onTarget(e.target.value);
          }}
          placeholder={t("entity-id")}
        />
      </FieldLabel>
    </div>
  );
}
