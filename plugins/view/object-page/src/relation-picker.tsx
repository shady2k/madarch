import { t } from "./messages.ts";
import { type ReactElement } from "react";
import {
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import type { CandidateOption } from "./relation-candidates.ts";

export { useTargetCandidates } from "./relation-candidates.ts";

interface PickerProps {
  readonly context: UiComponentContext;
  readonly colOptions: readonly { readonly value: string; readonly label: string }[];
  readonly targetCol: string;
  readonly candidates: readonly CandidateOption[];
  readonly query: string;
  readonly loading?: boolean;
  readonly truncated?: boolean;
  readonly targetId: string;
  readonly onCol: (next: string) => void;
  readonly onQuery: (next: string) => void;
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
}: Pick<
  PickerProps,
  "context" | "colOptions" | "targetCol" | "candidates" | "targetId" | "onCol" | "onTarget"
>): ReactElement {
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

function TargetIdInput({ context, targetId, onTarget }: Pick<PickerProps, "context" | "targetId" | "onTarget">) {
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  return (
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
  );
}

function ManualIdField(props: Pick<PickerProps, "context" | "targetId" | "onTarget">) {
  const Disclosure = props.context.component("ui.disclosure");
  return (
    <Disclosure label={t("enter-id-manually")}>
      <TargetIdInput {...props} />
    </Disclosure>
  );
}

export function TargetPicker(props: PickerProps): ReactElement {
  if (!props.colOptions.length)
    return <TargetIdInput context={props.context} targetId={props.targetId} onTarget={props.onTarget} />;
  const needle = props.query.trim();
  const Input = props.context.component<UiInputProps>("ui.input");
  return (
    <div className="flex min-w-0 w-full max-w-full flex-col gap-2">
      <Input
        type="search"
        value={props.query}
        className="w-full max-w-full min-w-0"
        aria-label={t("search-target-placeholder")}
        placeholder={t("search-target-placeholder")}
        onChange={(e) => {
          props.onQuery(e.target.value);
        }}
      />
      <TargetMenus {...props} />
      {props.truncated ? <p className="m-0 text-small text-muted">{t("search-truncated")}</p> : null}
      {needle && !props.loading && !props.candidates.length && !props.truncated ? (
        <p className="m-0 text-small text-muted">{t("no-target-matches")}</p>
      ) : null}
      <ManualIdField context={props.context} targetId={props.targetId} onTarget={props.onTarget} />
    </div>
  );
}
