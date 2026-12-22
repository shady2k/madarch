import { useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormProps,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { CreateFields, type DraftState } from "./create-fields.tsx";
import { t } from "./messages.ts";

const INITIAL_DRAFT: DraftState = {
  identifier: "",
  name: "",
  definition: "",
  synonyms: "",
  context: "",
  ambiguous: "",
  status: "active",
};

function buildPayload(draft: DraftState) {
  const synonyms = draft.synonyms
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    requestId: createRequestId(),
    identifier: draft.identifier.trim(),
    name: draft.name.trim(),
    definition: draft.definition.trim(),
    status: draft.status,
    ...(synonyms.length ? { synonyms } : {}),
    ...(draft.context.trim() ? { context: draft.context.trim() } : {}),
    ...(draft.ambiguous.trim() ? { ambiguous: draft.ambiguous.trim() } : {}),
  };
}

function useCreateSubmit(context: UiComponentContext, onCreated: () => void, onClose: () => void) {
  const [draft, setDraft] = useState<DraftState>(INITIAL_DRAFT);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!draft.identifier.trim() || !draft.name.trim() || !draft.definition.trim()) {
      setError(t("create-required"));
      return;
    }
    setSaving(true);
    setError("");
    const outcome = await invokeFormWrite(() =>
      context.invoke("glossary-term.create", buildPayload(draft), context.signal),
    );
    setSaving(false);
    if (outcome === "committed") {
      setDraft(INITIAL_DRAFT);
      onCreated();
      onClose();
    } else setError(outcome === "unknown" ? t("create-unknown") : t("create-failed"));
  };
  return { draft, setDraft, error, saving, submit };
}

function CreateForm(p: {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useCreateSubmit>;
  readonly onClose: () => void;
}): ReactElement {
  const Form = p.context.component<UiFormProps>("ui.form");
  const Button = p.context.component<UiButtonProps>("ui.button");
  const onSubmit = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    void p.state.submit();
  };
  const onPatch = (patch: Partial<DraftState>) => {
    p.state.setDraft((prev) => ({ ...prev, ...patch }));
  };
  return (
    <Form onSubmit={onSubmit}>
      <CreateFields context={p.context} draft={p.state.draft} onPatch={onPatch} />
      <div className="flex items-center gap-2 pt-2">
        <Button type="submit" size="sm" disabled={p.state.saving}>
          {t("create-submit")}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={p.onClose}>
          {t("cancel")}
        </Button>
      </div>
    </Form>
  );
}

export function CreateTermDrawer(p: {
  readonly context: UiComponentContext;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}): ReactElement | null {
  const Sheet = p.context.component<UiSheetProps>("ui.sheet");
  const Alert = p.context.component<UiAlertProps>("ui.alert");
  const state = useCreateSubmit(p.context, p.onCreated, p.onClose);
  if (!p.open) return null;
  const onOpenChange = (next: boolean) => {
    if (!next) p.onClose();
  };
  return (
    <Sheet
      open
      side="right"
      title={t("create-title")}
      closeLabel={t("close")}
      className="w-[min(460px,_94vw)]"
      onOpenChange={onOpenChange}
    >
      <p className="m-0 mb-3 text-[var(--fs-small)] text-secondary">{t("create-hint")}</p>
      {state.error ? (
        <Alert variant="problem" className="mb-3">
          {state.error}
        </Alert>
      ) : null}
      <CreateForm context={p.context} state={state} onClose={p.onClose} />
    </Sheet>
  );
}
