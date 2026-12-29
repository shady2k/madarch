import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiConfirmationPanelProps,
  UiDialogProps,
  UiFormActionsProps,
  UiFormFieldProps,
  UiFormLayoutProps,
  UiFormProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { useEventCatalog } from "./model.ts";
import { operationTitle } from "./description.ts";
import { fieldMenu } from "./dispatch.tsx";
import { t } from "./messages.ts";
import { available, labelOf, type Bindings } from "./rows.tsx";
import { useEditor, type Props } from "./editor-model.ts";

type Sub = {
  readonly context: UiComponentContext;
  readonly bindings: Bindings;
  readonly state: ReturnType<typeof useEditor>;
};
const btn = (B: React.ComponentType<UiButtonProps>, label: string, disabled: boolean, onClick?: () => void) => (
  <B
    type={onClick ? "button" : "submit"}
    variant={onClick ? "outline" : "default"}
    disabled={disabled}
    {...(onClick && { onClick })}
  >
    {label}
  </B>
);
function DeleteConfirm({
  B,
  Panel,
  state,
}: {
  readonly B: React.ComponentType<UiButtonProps>;
  readonly Panel: React.ComponentType<UiConfirmationPanelProps>;
  readonly state: Sub["state"];
}) {
  return (
    <Panel>
      <span>{t("confirm-delete")}</span>
      <div className="flex flex-wrap gap-2">
        <B
          type="button"
          variant="outline"
          disabled={state.pending}
          onClick={() => {
            state.setConfirm(false);
          }}
        >
          {t("close")}
        </B>
        <B
          type="button"
          disabled={state.pending}
          onClick={() => {
            void state.write(true);
          }}
        >
          {t("delete")}
        </B>
      </div>
    </Panel>
  );
}
function Actions({ context, bindings, state }: Sub) {
  const FormActions = context.component<UiFormActionsProps>("ui.form-actions");
  const B = context.component<UiButtonProps>("ui.button");
  const Panel = context.component<UiConfirmationPanelProps>("ui.confirmation-panel");
  const canDel = Boolean(state.id && available(context, bindings.operations?.rule?.delete));
  return (
    <>
      <FormActions>
        {btn(B, t("save"), state.pending)}
        {canDel &&
          btn(B, t("delete"), state.pending, () => {
            state.setConfirm(true);
          })}
      </FormActions>
      {state.confirm && <DeleteConfirm B={B} Panel={Panel} state={state} />}
    </>
  );
}
type FieldMeta = { readonly placeholder: string; readonly hint: string };
const FIELD_META: Readonly<Record<string, () => FieldMeta>> = {
  name: () => ({ placeholder: t("name-placeholder"), hint: t("name-hint") }),
  topic: () => ({ placeholder: t("topic-placeholder"), hint: t("topic-hint") }),
  cron: () => ({ placeholder: t("cron-example-value"), hint: t("cron-example") }),
  zone: () => ({ placeholder: t("zone-placeholder"), hint: t("zone-hint") }),
  input: () => ({ placeholder: t("input-placeholder"), hint: t("input-hint") }),
};
const EMPTY_META = (): FieldMeta => ({ placeholder: "", hint: "" });
function fieldMeta(key: string): FieldMeta {
  return (FIELD_META[key] ?? EMPTY_META)();
}
function inputError(value: string): string | undefined {
  if (!value.trim()) return undefined;
  try {
    JSON.parse(value);
    return undefined;
  } catch {
    return t("invalid-json");
  }
}
function OperationField({ context, bindings, state }: Sub) {
  const current = state.fields.operation;
  const options = context.operations
    .filter((item) => item.dispatch || item.name === current)
    .map(({ name }) => ({ value: name, label: operationTitle(context, name) ?? t("operation") }));
  if (current && !options.some((item) => item.value === current)) {
    options.unshift({ value: current, label: operationTitle(context, current) ?? t("operation") });
  }
  return fieldMenu(
    context,
    labelOf(bindings, "operation"),
    current,
    options,
    (value) => {
      state.change("operation", value);
    },
    state.pending,
    { hint: t("operation-hint"), required: true },
  );
}
function TriggerMode({ context, state }: Sub) {
  return fieldMenu(
    context,
    t("trigger"),
    state.fields.mode,
    ["manual", "event", "schedule"].map((value) => ({ value, label: t(value) })),
    (value) => {
      state.change("mode", value);
    },
    state.pending,
    { required: true },
  );
}
function Topic({ context, bindings, state }: Sub) {
  const events = useEventCatalog(context);
  const topic = state.fields.topic;
  const options =
    topic && !events.some((item) => item.value === topic)
      ? [{ value: topic, label: t("event-unavailable") }, ...events]
      : events;
  return fieldMenu(
    context,
    labelOf(bindings, "topic"),
    topic,
    options,
    (value) => {
      state.change("topic", value);
    },
    state.pending,
    { required: true },
  );
}
function TextField({
  context,
  bindings,
  state,
  field,
  label,
}: Sub & { field: "name" | "input" | "cron" | "zone"; label: "name" | "input" | "cron" | "timeZone" }) {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  const error = field === "input" ? inputError(state.fields.input) : undefined;
  return (
    <Field label={labelOf(bindings, label)} {...fieldMeta(field)} {...(error === undefined ? {} : { error })}>
      <Input
        disabled={state.pending}
        value={state.fields[field]}
        onChange={({ target }) => {
          state.change(field, target.value);
        }}
      />
    </Field>
  );
}
function Fields(props: Sub) {
  const { context, bindings, state } = props;
  const B = context.component<UiButtonProps>("ui.button");
  const FormActions = context.component<UiFormActionsProps>("ui.form-actions");
  return (
    <>
      <TextField {...props} field="name" label="name" />
      <TriggerMode {...props} />
      {state.fields.mode === "event" && <Topic {...props} />}
      {state.fields.mode === "schedule" && (
        <>
          <TextField {...props} field="cron" label="cron" />
          <TextField {...props} field="zone" label="timeZone" />
        </>
      )}
      <OperationField {...props} />
      <TextField {...props} field="input" label="input" />
      <FormActions>
        {btn(B, labelOf(bindings, state.fields.enabled ? "enabled" : "paused"), state.pending, () => {
          state.set((p) => ({ ...p, enabled: !p.enabled }));
        })}
      </FormActions>
    </>
  );
}
export function RuleEditor(props: Props) {
  const { context, bindings, close } = props;
  const state = useEditor(props);
  const [Dialog, Alert, Form, Layout] = [
    context.component<UiDialogProps>("ui.dialog"),
    context.component<UiAlertProps>("ui.alert"),
    context.component<UiFormProps>("ui.form"),
    context.component<UiFormLayoutProps>("ui.form-layout"),
  ];
  return (
    <Dialog
      open
      title={state.id ? t("edit") : t("create")}
      closeLabel={t("close")}
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <Form
        dialog
        focusInvalid={Boolean(inputError(state.fields.input))}
        onSubmit={(e) => {
          e.preventDefault();
          void state.write(false);
        }}
      >
        <Layout>
          <Fields context={context} bindings={bindings} state={state} />
          {state.failed && <Alert variant="problem">{t("write-error")}</Alert>}
          <Actions context={context} bindings={bindings} state={state} />
        </Layout>
      </Form>
    </Dialog>
  );
}
