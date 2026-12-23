import { useState, type ReactElement } from "react";
import { type UiButtonProps, type UiComponentContext, type UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

function SaveButtons(p: {
  readonly context: UiComponentContext;
  readonly disabled: boolean;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <>
      <Button
        type="button"
        variant="default"
        size="sm"
        disabled={p.disabled}
        data-testid="save-as-submit"
        onClick={p.onSave}
      >
        {t("save")}
      </Button>
      <Button type="button" variant="ghost" size="sm" data-testid="save-as-cancel" onClick={p.onCancel}>
        {t("cancel")}
      </Button>
    </>
  );
}

export function SaveAsBar(p: {
  readonly context: UiComponentContext;
  readonly onSave: (title: string) => void;
  readonly onCancel: () => void;
}): ReactElement {
  const [title, setTitle] = useState("");
  const Input = p.context.component<UiInputProps>("ui.input");
  const submit = () => {
    if (title.trim()) p.onSave(title.trim());
  };
  const onInput = (e: { readonly target: { readonly value: string } }) => {
    setTitle(e.target.value);
  };
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line p-2"
      data-testid="collection-save-as-bar"
    >
      <Input
        type="text"
        aria-label={t("save-title-placeholder")}
        placeholder={t("save-title-placeholder")}
        value={title}
        className="w-56"
        data-testid="save-as-title"
        onChange={onInput}
      />
      <SaveButtons context={p.context} disabled={!title.trim()} onSave={submit} onCancel={p.onCancel} />
    </div>
  );
}

function PageNavButtons(p: {
  readonly context: UiComponentContext;
  readonly prevDisabled: boolean;
  readonly nextDisabled: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex items-center gap-1.5">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={p.prevDisabled}
        data-testid="collection-page-prev"
        onClick={p.onPrev}
      >
        {t("prev")}
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={p.nextDisabled}
        data-testid="collection-page-next"
        onClick={p.onNext}
      >
        {t("next")}
      </Button>
    </div>
  );
}

export function PaginationBar(p: {
  readonly context: UiComponentContext;
  readonly offset: number;
  readonly limit: number;
  readonly total: number;
  readonly busy: boolean;
  readonly onPage: (offset: number) => void;
}): ReactElement | null {
  if (p.total <= p.limit) return null;
  const info = t("page-info", { from: p.offset + 1, to: Math.min(p.offset + p.limit, p.total), total: p.total });
  return (
    <div className="flex items-center justify-between gap-2 pt-1" data-testid="collection-pagination">
      <span className="text-meta text-muted">{info}</span>
      <PageNavButtons
        context={p.context}
        prevDisabled={p.busy || p.offset <= 0}
        nextDisabled={p.busy || p.offset + p.limit >= p.total}
        onPrev={() => {
          p.onPage(Math.max(0, p.offset - p.limit));
        }}
        onNext={() => {
          p.onPage(p.offset + p.limit);
        }}
      />
    </div>
  );
}
