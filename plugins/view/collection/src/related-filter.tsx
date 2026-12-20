import { useState, type ReactElement } from "react";
import {
  text,
  type UiButtonProps,
  type UiChoiceMenuProps,
  type UiComponentContext,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { Projection } from "./projection-state.ts";
import { useCollectionRows } from "./use-collection.ts";

interface Props {
  readonly context: UiComponentContext;
  readonly projection: Projection;
}

interface ChoiceProps {
  readonly context: UiComponentContext;
  readonly selected: string;
  readonly setSelected: (id: string) => void;
}

function RelatedChoices({ context, selected, setSelected }: ChoiceProps): ReactElement {
  const [operation, setOperation] = useState("");
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const collections = context.operations.filter(({ collection }) => collection?.detail);
  const detail = collections.find(({ name }) => name === operation)?.collection?.detail;
  const { rows } = useCollectionRows(context, operation || undefined, 0, undefined, "", false);
  const options = (rows ?? []).flatMap((row) => {
    if (!detail) return [];
    const id = row[detail.idField];
    return typeof id === "string" ? [{ value: id, label: text(row[detail.titleField ?? "title"] ?? id) }] : [];
  });
  return (
    <>
      <Choice
        label={t("related-collection")}
        value={operation}
        onChange={setOperation}
        options={[
          { value: "", label: t("choose-collection") },
          ...collections.map(({ name, collection }) => ({ value: name, label: collection?.label ?? name })),
        ]}
      />
      {options.length > 0 && (
        <Choice
          label={t("choose-related")}
          value={selected}
          onChange={setSelected}
          options={[{ value: "", label: t("choose-related") }, ...options]}
        />
      )}
    </>
  );
}

export function RelatedFilter({ context, projection }: Props): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const [draft, setDraft] = useState(projection.related);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <RelatedChoices context={context} selected={draft} setSelected={setDraft} />
      <Input
        aria-label={t("related-object")}
        value={draft}
        placeholder={t("related-object")}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
      <Button
        onClick={() => {
          projection.change("related", draft.trim());
        }}
      >
        {t("apply-filter")}
      </Button>
      <Button
        variant="outline"
        onClick={() => {
          setDraft("");
          projection.change("related", "");
        }}
      >
        {t("clear-filter")}
      </Button>
    </div>
  );
}
