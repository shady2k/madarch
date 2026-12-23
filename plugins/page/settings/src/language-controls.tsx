import { useId, useRef, useState, type ReactElement } from "react";
import {
  invokeFormWrite,
  type UiButtonProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Props = {
  readonly context: UiComponentContext;
  readonly saved: string;
  readonly mode: "single" | "list";
  readonly canEdit: boolean;
  readonly onSaved: () => void;
};

type Editor = ReturnType<typeof useEditor>;

const languagePatch = (mode: Props["mode"], text: string) =>
  mode === "single"
    ? { contentLanguage: text }
    : {
        translationLanguages: text
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      };

function useEditor({ saved, mode, context, canEdit, onSaved }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(saved);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const cancel = () => {
    if (input.current) input.current.value = saved;
    setDraft(saved);
    setStatus("");
  };
  const save = async () => {
    const text = input.current?.value ?? draft;
    if (!canEdit || saving || text === saved) return;
    const patch = languagePatch(mode, text);
    setSaving(true);
    const outcome = await invokeFormWrite(() => context.invoke("workspace.update-settings", patch, context.signal));
    setSaving(false);
    setStatus(outcome === "committed" ? t("lang-saved") : t("lang-save-failed"));
    if (outcome === "committed") onSaved();
  };
  return { input, draft, status, saving, dirty: draft !== saved, cancel, setDraft, save };
}

type FieldProps = { readonly p: Props; readonly helpId: string; readonly state: Editor };

function LanguageField({ p, helpId, state: s }: FieldProps): ReactElement {
  const Label = p.context.component<UiFieldLabelProps>("ui.field-label");
  const Input = p.context.component<UiInputProps>("ui.input");
  const single = p.mode === "single";
  return (
    <div className="min-w-0">
      <Label stacked small>
        {single ? t("content-language") : t("translation-languages")}
        <Input
          ref={s.input}
          value={s.draft}
          disabled={!p.canEdit || s.saving}
          aria-describedby={helpId}
          placeholder={single ? t("lang-code-placeholder") : t("translation-languages-example")}
          onChange={(e) => {
            s.setDraft(e.target.value);
          }}
        />
      </Label>
      <p id={helpId} className="m-0 mt-1.5 text-[var(--fs-small)] text-secondary [overflow-wrap:anywhere]">
        {single ? t("content-language-help") : t("translation-languages-help")}
      </p>
    </div>
  );
}

function EditorActions({ context, state: s }: { context: UiComponentContext; state: Editor }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="submit" size="sm" disabled={s.saving}>
        {t("save")}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={s.saving} onClick={s.cancel}>
        {t("cancel")}
      </Button>
    </div>
  );
}

export function LanguageControls(p: Props): ReactElement {
  const s = useEditor(p);
  const Form = p.context.component<UiFormProps>("ui.form");
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        void s.save();
      }}
    >
      <LanguageField p={p} helpId={useId()} state={s} />
      {p.canEdit && s.dirty ? <EditorActions context={p.context} state={s} /> : null}
      {s.status ? (
        <p role="status" className="m-0 text-[var(--fs-small)] text-secondary">
          {s.status}
        </p>
      ) : null}
    </Form>
  );
}
