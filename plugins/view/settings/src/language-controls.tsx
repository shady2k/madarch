import { useState, type ReactElement } from "react";
import { invokeFormWrite, type UiButtonProps, type UiComponentContext, type UiInputProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

const pickBtnClass = (active: boolean) =>
  active ? "border-[var(--border-strong)] bg-[var(--surface-active)] text-ink" : "text-secondary hover:text-ink";

function normalizeTag(value: string): string | null {
  try {
    return Intl.getCanonicalLocales(value.trim())[0] ?? null;
  } catch {
    return null;
  }
}

function SaveBar(p: {
  readonly context: UiComponentContext;
  readonly saving: boolean;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex items-center gap-2 pt-1">
      <Button size="sm" disabled={p.saving} onClick={p.onSave}>
        {t("save")}
      </Button>
      <Button variant="ghost" size="sm" onClick={p.onCancel}>
        {t("cancel")}
      </Button>
    </div>
  );
}

function useLanguageSave(context: UiComponentContext, savedLang: string, onSaved: () => void) {
  const [code, setCode] = useState(savedLang);
  const [otherText, setOtherText] = useState(savedLang === "en" || savedLang === "ru" ? "" : savedLang);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const save = async () => {
    const tag = normalizeTag(code);
    if (!tag) {
      setStatus(t("lang-invalid"));
      return;
    }
    setSaving(true);
    const outcome = await invokeFormWrite(() =>
      context.invoke("workspace.update-settings", { contentLanguage: tag }, context.signal),
    );
    setSaving(false);
    setStatus(outcome === "committed" ? t("lang-saved") : t("lang-save-failed"));
    if (outcome === "committed") onSaved();
  };
  return { code, setCode, otherText, setOtherText, status, setStatus, saving, save };
}

function LangButtons(p: {
  readonly context: UiComponentContext;
  readonly code: string;
  readonly otherText: string;
  readonly canEdit: boolean;
  readonly onPick: (value: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const isCustom = p.code !== "en" && p.code !== "ru";
  const items: readonly (readonly [string, string, boolean])[] = [
    ["en", t("lang-en"), p.code === "en"],
    ["ru", t("lang-ru"), p.code === "ru"],
    [p.otherText || "pl", t("lang-other"), isCustom],
  ];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {items.map(([value, label, active]) => (
        <Button
          key={label}
          variant={active ? "outline" : "ghost"}
          size="sm"
          disabled={!p.canEdit}
          aria-pressed={active}
          className={pickBtnClass(active)}
          onClick={() => {
            p.onPick(value);
          }}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

function CustomLangInput(p: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly canEdit: boolean;
  readonly onChange: (e: { target: { value: string } }) => void;
}): ReactElement | null {
  const Input = p.context.component<UiInputProps>("ui.input");
  if (p.value === "en" || p.value === "ru") return null;
  return (
    <Input
      value={p.value}
      disabled={!p.canEdit}
      placeholder={t("lang-code-placeholder")}
      aria-label={t("lang-code-placeholder")}
      onChange={p.onChange}
    />
  );
}

export function LanguageControls(p: {
  readonly context: UiComponentContext;
  readonly savedLang: string;
  readonly canEdit: boolean;
  readonly onSaved: () => void;
}): ReactElement {
  const s = useLanguageSave(p.context, p.savedLang, p.onSaved);
  const pick = (v: string) => {
    s.setCode(v);
    s.setStatus("");
  };
  const onOther = (e: { target: { value: string } }) => {
    s.setOtherText(e.target.value);
    pick(e.target.value);
  };
  const dirty = s.code !== p.savedLang && p.canEdit;
  const onSave = () => {
    void s.save();
  };
  const onCancel = () => {
    pick(p.savedLang);
  };
  return (
    <div className="flex flex-col gap-2">
      <LangButtons context={p.context} code={s.code} otherText={s.otherText} canEdit={p.canEdit} onPick={pick} />
      <CustomLangInput context={p.context} value={s.code} canEdit={p.canEdit} onChange={onOther} />
      <p className="m-0 text-[var(--fs-small)] text-secondary">{t("content-language-help")}</p>
      {dirty ? <SaveBar context={p.context} saving={s.saving} onSave={onSave} onCancel={onCancel} /> : null}
      {s.status ? (
        <p role="status" className="m-0 text-[var(--fs-small)] text-secondary">
          {s.status}
        </p>
      ) : null}
    </div>
  );
}
