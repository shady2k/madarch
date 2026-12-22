import type { ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiFieldLabelProps,
  UiInputProps,
  UiTextareaProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

export interface DraftState {
  identifier: string;
  name: string;
  definition: string;
  synonyms: string;
  context: string;
  ambiguous: string;
  status: "active" | "deprecated";
}

function StatusChoice({
  context,
  status,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly status: "active" | "deprecated";
  readonly onChange: (next: "active" | "deprecated") => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  const opt = (value: "active" | "deprecated", label: string) => (
    <Button
      variant={status === value ? "outline" : "ghost"}
      size="sm"
      aria-pressed={status === value}
      {...(status === value ? { className: "bg-[var(--surface-active)] text-ink" } : {})}
      onClick={() => {
        onChange(value);
      }}
    >
      {label}
    </Button>
  );
  return (
    <div className="grid gap-1">
      <FieldLabel block small muted>
        {t("status")}
      </FieldLabel>
      <div className="flex items-center gap-1.5">
        {opt("active", t("status-active"))}
        {opt("deprecated", t("status-deprecated"))}
      </div>
    </div>
  );
}

function TextField({
  context,
  label,
  value,
  placeholder,
  onChange,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly onChange: (value: string) => void;
}): ReactElement {
  const Input = context.component<UiInputProps>("ui.input");
  const FieldLabel = context.component<UiFieldLabelProps>("ui.field-label");
  return (
    <FieldLabel stacked small>
      <span>{label}</span>
      <Input
        value={value}
        {...(placeholder ? { placeholder } : {})}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </FieldLabel>
  );
}

function PrimaryFields(p: {
  readonly context: UiComponentContext;
  readonly draft: DraftState;
  readonly patchText: (k: "identifier" | "name" | "synonyms" | "context" | "ambiguous") => (v: string) => void;
  readonly onPatch: (patch: Partial<DraftState>) => void;
}): ReactElement {
  const Textarea = p.context.component<UiTextareaProps>("ui.textarea");
  const FieldLabel = p.context.component<UiFieldLabelProps>("ui.field-label");
  return (
    <>
      <TextField
        context={p.context}
        label={t("identifier")}
        value={p.draft.identifier}
        onChange={p.patchText("identifier")}
      />
      <TextField context={p.context} label={t("name")} value={p.draft.name} onChange={p.patchText("name")} />
      <FieldLabel stacked small>
        <span>{t("definition")}</span>
        <Textarea
          value={p.draft.definition}
          onChange={(e) => {
            p.onPatch({ definition: e.target.value });
          }}
        />
      </FieldLabel>
    </>
  );
}

export function CreateFields(p: {
  readonly context: UiComponentContext;
  readonly draft: DraftState;
  readonly onPatch: (patch: Partial<DraftState>) => void;
}): ReactElement {
  const patchText = (k: "identifier" | "name" | "synonyms" | "context" | "ambiguous") => (v: string) => {
    p.onPatch({ [k]: v });
  };
  return (
    <>
      <PrimaryFields context={p.context} draft={p.draft} patchText={patchText} onPatch={p.onPatch} />
      <StatusChoice
        context={p.context}
        status={p.draft.status}
        onChange={(status) => {
          p.onPatch({ status });
        }}
      />
      <TextField
        context={p.context}
        label={t("synonyms")}
        value={p.draft.synonyms}
        placeholder={t("synonyms-placeholder")}
        onChange={patchText("synonyms")}
      />
      <TextField context={p.context} label={t("context")} value={p.draft.context} onChange={patchText("context")} />
      <TextField
        context={p.context}
        label={t("ambiguous")}
        value={p.draft.ambiguous}
        onChange={patchText("ambiguous")}
      />
    </>
  );
}
