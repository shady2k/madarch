import { useEffect, useState, type ReactElement } from "react";
import { createRequestId, invokeFormWrite, type UiAlertProps, type UiButtonProps } from "@madarch/contract-ui";
import type { UiFormProps, UiSheetProps } from "@madarch/contract-ui";
import { CreateFields, type DraftState } from "./create-fields.tsx";
import { t, tKey } from "./messages.ts";
import type { GlossaryEnv, GlossarySchema } from "./model.ts";
function initialDraft(schema: GlossarySchema | null): DraftState {
  const out: DraftState = {};
  for (const [name] of schema?.fields ?? []) out[name] = schema?.rules[name]?.values?.[0] ?? "";
  return out;
}
const fieldValue = (raw: string, rule: GlossarySchema["rules"][string] | undefined) => {
  if (rule?.type === "text-list") {
    const list = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return list.length ? list : undefined;
  }
  return raw || !rule?.nullable ? raw : undefined;
};
function buildPayload(draft: DraftState, schema: GlossarySchema | null) {
  const payload: Record<string, unknown> = { requestId: createRequestId() };
  for (const [name] of schema?.fields ?? []) {
    const value = fieldValue((draft[name] ?? "").trim(), schema?.rules[name]);
    if (value !== undefined) payload[name] = value;
  }
  return payload;
}
const missingRequired = (draft: DraftState, schema: GlossarySchema) =>
  schema.fields.some(
    ([n]) => !schema.rules[n]?.nullable && !schema.rules[n]?.values?.length && !(draft[n] ?? "").trim(),
  );
const draftError = (draft: DraftState, schema: GlossarySchema | null) =>
  !schema?.fields.length ? t("schema-unavailable") : missingRequired(draft, schema) ? t("create-required") : "";
function useCreateSubmit(env: GlossaryEnv, onCreated: () => void, onClose: () => void) {
  const { context, bindings, schema } = env;
  const [draft, setDraft] = useState<DraftState>(() => initialDraft(schema));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setDraft(initialDraft(schema));
  }, [schema]);
  const submit = async () => {
    const op = bindings?.operations?.create;
    if (!op || !context.operations.some(({ name }) => name === op)) {
      setError(t("create-failed"));
      return;
    }
    const invalid = draftError(draft, schema);
    if (invalid) {
      setError(invalid);
      return;
    }
    setSaving(true);
    setError("");
    const outcome = await invokeFormWrite(() => context.invoke(op, buildPayload(draft, schema), context.signal));
    setSaving(false);
    if (outcome === "committed") {
      setDraft(initialDraft(schema));
      onCreated();
      onClose();
    } else setError(outcome === "unknown" ? t("create-unknown") : t("create-failed"));
  };
  return { draft, setDraft, error, saving, submit };
}
function CreateForm(p: {
  readonly env: GlossaryEnv;
  readonly state: ReturnType<typeof useCreateSubmit>;
  readonly onClose: () => void;
}): ReactElement {
  const [Form, Button] = [
    p.env.context.component<UiFormProps>("ui.form"),
    p.env.context.component<UiButtonProps>("ui.button"),
  ];
  return (
    <Form
      onSubmit={(e) => {
        e.preventDefault();
        void p.state.submit();
      }}
    >
      <CreateFields
        env={p.env}
        draft={p.state.draft}
        onPatch={(n, v) => {
          p.state.setDraft((prev) => ({ ...prev, [n]: v }));
        }}
      />
      <div className="flex items-center gap-2 pt-2">
        <Button type="submit" size="sm" disabled={p.state.saving || !p.env.schema?.fields.length}>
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
  readonly env: GlossaryEnv;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onCreated: () => void;
}): ReactElement | null {
  const [Sheet, Alert] = [
    p.env.context.component<UiSheetProps>("ui.sheet"),
    p.env.context.component<UiAlertProps>("ui.alert"),
  ];
  const state = useCreateSubmit(p.env, p.onCreated, p.onClose);
  if (!p.open) return null;
  const [op, hintKey] = [p.env.bindings?.operations?.create, p.env.bindings?.createHintKey];
  return (
    <Sheet
      open
      side="right"
      title={t("create-title")}
      closeLabel={t("close")}
      className="w-[min(460px,_94vw)]"
      onOpenChange={(next) => {
        if (!next) p.onClose();
      }}
    >
      {hintKey && op ? (
        <p className="m-0 mb-3 text-[var(--fs-small)] text-secondary">{tKey(hintKey, { operation: op })}</p>
      ) : null}
      {state.error ? (
        <Alert variant="problem" className="mb-3">
          {state.error}
        </Alert>
      ) : null}
      <CreateForm env={p.env} state={state} onClose={p.onClose} />
    </Sheet>
  );
}
