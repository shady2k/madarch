import { useId, useRef, useState, type ReactElement } from "react";
import {
  invokeFormWrite,
  type UiBadgeProps,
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

const languagePatch = (mode: Props["mode"], text: string) =>
  mode === "single"
    ? { contentLanguage: text }
    : {
        translationLanguages: text.trim()
          ? text
              .split(",")
              .map((part) => part.trim())
              .filter(Boolean)
          : [],
      };

function useEditor({ saved, mode, context, canEdit, onSaved }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  const cancel = () => {
    if (input.current) input.current.value = saved;
    setStatus("");
  };
  const save = async () => {
    const text = input.current?.value;
    if (!canEdit || saving || text === undefined || text === saved) return;
    const patch = languagePatch(mode, text);
    setSaving(true);
    const outcome = await invokeFormWrite(() => context.invoke("workspace.update-settings", patch, context.signal));
    setSaving(false);
    setStatus(outcome === "committed" ? t("lang-saved") : t("lang-save-failed"));
    if (outcome === "committed") onSaved();
  };
  return { input, status, saving, cancel, save };
}

function EditorActions({ context, state: s }: { context: UiComponentContext; state: ReturnType<typeof useEditor> }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <Button type="submit" size="sm" disabled={s.saving}>
        {t("save")}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={s.saving} onClick={s.cancel}>
        {t("cancel")}
      </Button>
    </>
  );
}

export function LanguageControls(p: Props): ReactElement {
  const s = useEditor(p),
    id = useId(),
    single = p.mode === "single";
  const Form = p.context.component<UiFormProps>("ui.form");
  const Label = p.context.component<UiFieldLabelProps>("ui.field-label");
  const Input = p.context.component<UiInputProps>("ui.input");
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        void s.save();
      }}
    >
      <Label stacked small>
        {single ? t("content-language") : t("translation-languages")}
        <Input
          defaultValue={p.saved}
          ref={s.input}
          disabled={!p.canEdit || s.saving}
          aria-describedby={id}
          placeholder={single ? t("lang-code-placeholder") : t("translation-languages-example")}
        />
      </Label>
      <Badge id={id} wrap>
        {single ? t("content-language-help") : t("translation-languages-help")}
      </Badge>
      {p.canEdit ? <EditorActions context={p.context} state={s} /> : null}
      {s.status ? <Badge role="status">{s.status}</Badge> : null}
    </Form>
  );
}
