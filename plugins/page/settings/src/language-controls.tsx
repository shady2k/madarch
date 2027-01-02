import { workspaceUpdateSettingsOperation } from "@madarch/contract-workspace-state";
import { useId, useRef, useState, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiCollectionMessageProps,
  type UiComponentContext,
  type UiFieldLabelProps,
  type UiFormProps,
  type UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type Props = {
  readonly context: UiComponentContext;
  readonly saved: string;
  readonly mode: "single" | "list" | "zone";
  readonly canEdit: boolean;
  readonly onSaved: () => void;
};

type Editor = ReturnType<typeof useEditor>;

const languagePatch = (mode: Props["mode"], text: string) => {
  if (mode === "single") return { contentLanguage: text };
  if (mode === "zone") return { timeZone: text };
  return {
    translationLanguages: text
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean),
  };
};
const labelKey = (mode: Props["mode"]) =>
  mode === "single" ? "content-language" : mode === "zone" ? "time-zone" : "translation-languages";
const helpKey = (mode: Props["mode"]) =>
  mode === "single" ? "content-language-help" : mode === "zone" ? "time-zone-help" : "translation-languages-help";
const placeholderKey = (mode: Props["mode"]) =>
  mode === "single" ? "lang-code-placeholder" : mode === "zone" ? "time-zone-example" : "translation-languages-example";

const canSave = (canEdit: boolean, saving: boolean, dirty: boolean) => canEdit && !saving && dirty;
const saveStatus = (mode: Props["mode"], outcome: boolean) => {
  if (mode === "zone") return outcome ? t("time-zone-saved") : t("time-zone-save-failed");
  return outcome ? t("lang-saved") : t("lang-save-failed");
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
    if (!canSave(canEdit, saving, text !== saved)) return;
    const patch = languagePatch(mode, text);
    setSaving(true);
    const outcome = await workspaceUpdateSettingsOperation
      .call({ invoke: (name, input) => context.invoke(name, input, context.signal) }, patch)
      .catch(() => false);
    setSaving(false);
    setStatus(saveStatus(mode, outcome));
    if (outcome) onSaved();
  };
  return { input, draft, status, saving, dirty: draft !== saved, cancel, setDraft, save };
}

type FieldProps = { readonly p: Props; readonly helpId: string; readonly state: Editor };

function LanguageField({ p, helpId, state: s }: FieldProps): ReactElement {
  const Label = p.context.component<UiFieldLabelProps>("ui.field-label");
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <div className="min-w-0">
      <Label stacked small>
        {t(labelKey(p.mode))}
        <Input
          ref={s.input}
          value={s.draft}
          disabled={!p.canEdit || s.saving}
          aria-describedby={helpId}
          placeholder={t(placeholderKey(p.mode))}
          onChange={(e) => {
            s.setDraft(e.target.value);
          }}
        />
      </Label>
      <p id={helpId} className="m-0 mt-1.5 text-small text-secondary [overflow-wrap:anywhere]">
        {t(helpKey(p.mode))}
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
  const Message = p.context.component<UiCollectionMessageProps>("ui.collection-message");
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        void s.save();
      }}
    >
      <LanguageField p={p} helpId={useId()} state={s} />
      {p.canEdit && s.dirty ? <EditorActions context={p.context} state={s} /> : null}
      {s.status ? <Message kind="message" text={s.status} className="text-secondary" /> : null}
    </Form>
  );
}
