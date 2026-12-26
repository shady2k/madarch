import { useEffect, useState, type ReactElement } from "react";
import {
  createRequestId,
  invokeFormWrite,
  type UiAlertProps,
  type UiComponentContext,
  type UiFormProps,
  type UiObjectBinding,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { EditFields } from "./object-edit.tsx";
import { buildCreateFields, parseEditSchema } from "./schema-edit.ts";

interface CreateProps {
  readonly context: UiComponentContext;
  readonly binding: UiObjectBinding;
  readonly operation: string;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
}

function useCreateRecord(p: CreateProps) {
  const { context, binding } = p;
  const { invoke, signal } = context;
  const [schema, setSchema] = useState<ReturnType<typeof parseEditSchema>>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const requestSignal = AbortSignal.any([signal, abort.signal]);
    void invoke(binding.schemaOperation, {}, requestSignal).then(
      (raw) => {
        if (!requestSignal.aborted) setSchema(parseEditSchema(raw, binding.collection.fields));
      },
      () => {
        if (!requestSignal.aborted) setFailed(true);
      },
    );
    return () => {
      abort.abort();
    };
  }, [binding.schemaOperation, binding.collection.fields, invoke, signal]);
  const submit = async () => {
    if (!schema || busy) return;
    setBusy(true);
    setFailed(false);
    const input = { ...buildCreateFields(schema, draft), requestId: createRequestId() };
    const result = await invokeFormWrite(() => invoke(p.operation, input, signal));
    setBusy(false);
    if (result === "committed") p.onSaved();
    else setFailed(true);
  };
  return { schema, draft, busy, failed, submit, setDraft };
}

export function CreateRecordForm(p: CreateProps): ReactElement {
  const { context, binding } = p;
  const { schema, draft, busy, failed, submit, setDraft } = useCreateRecord(p);
  const Form = context.component<UiFormProps>("ui.form");
  const Alert = context.component<UiAlertProps>("ui.alert");
  return (
    <>
      {failed ? <Alert variant="problem">{t("create-failed")}</Alert> : null}
      {schema ? (
        <Form
          dialog
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <EditFields
            dialog
            context={context}
            binding={binding}
            fields={schema.fields}
            draft={draft}
            busy={busy}
            onField={(key, value) => {
              setDraft((previous) => ({ ...previous, [key]: value }));
            }}
            submitLabel={t("create")}
            onCancel={p.onCancel}
          />
        </Form>
      ) : !failed ? (
        t("loading")
      ) : null}
    </>
  );
}
