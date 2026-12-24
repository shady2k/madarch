import { useRef, useState, type ReactElement } from "react";
import {
  invokeFormWrite,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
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
const saveStatus = (mode: Props["mode"], outcome: string) => {
  const prefix = mode === "zone" ? "time-zone" : "lang";
  return outcome === "committed" ? t(`${prefix}-saved`) : t(`${prefix}-save-failed`);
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
    const outcome = await invokeFormWrite(() => context.invoke("workspace.update-settings", patch, context.signal));
    setSaving(false);
    setStatus(saveStatus(mode, outcome));
    if (outcome === "committed") onSaved();
  };
  return { input, draft, status, saving, dirty: draft !== saved, cancel, setDraft, save };
}

type FieldProps = { readonly p: Props; readonly state: Editor };

function LanguageField({ p, state: s }: FieldProps): ReactElement {
  const Field = p.context.component<UiFormFieldProps>("ui.form-field");
  const Input = p.context.component<UiInputProps>("ui.input");
  return (
    <Field label={t(labelKey(p.mode))} hint={t(helpKey(p.mode))} placeholder={t(placeholderKey(p.mode))}>
      <Input
        ref={s.input}
        value={s.draft}
        disabled={!p.canEdit || s.saving}
        onChange={(e) => {
          s.setDraft(e.target.value);
        }}
      />
    </Field>
  );
}

function EditorActions({ context, state: s }: { context: UiComponentContext; state: Editor }) {
  const Button = context.component<UiButtonProps>("ui.button");
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  return (
    <Actions>
      <Button type="submit" size="sm" disabled={s.saving}>
        {t("save")}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={s.saving} onClick={s.cancel}>
        {t("cancel")}
      </Button>
    </Actions>
  );
}

export function LanguageControls(p: Props): ReactElement {
  const s = useEditor(p);
  const Form = p.context.component<UiFormProps>("ui.form");
  const Layout = p.context.component<UiFormLayoutProps>("ui.form-layout");
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        void s.save();
      }}
    >
      <Layout>
        <LanguageField p={p} state={s} />
        {p.canEdit && s.dirty ? <EditorActions context={p.context} state={s} /> : null}
        {s.status ? (
          <p role="status" className="m-0 text-small text-secondary">
            {s.status}
          </p>
        ) : null}
      </Layout>
    </Form>
  );
}
