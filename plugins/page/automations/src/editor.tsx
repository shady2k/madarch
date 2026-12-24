import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiDialogProps,
  UiFieldLabelProps,
  UiFormActionsProps,
  UiFormLayoutProps,
  UiFormProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { available, labelOf, type Bindings } from "./rows.tsx";
import { useEditor, type Props } from "./editor-model.ts";

const FIELDS = [
  ["name", "name"],
  ["topic", "topic"],
  ["cron", "cron"],
  ["zone", "timeZone"],
  ["operation", "operation"],
  ["input", "input"],
] as const;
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
function Actions({ context, bindings, state }: Sub) {
  const FormActions = context.component<UiFormActionsProps>("ui.form-actions");
  const B = context.component<UiButtonProps>("ui.button");
  const canDel = Boolean(state.id && available(context, bindings.operations?.rule?.delete));
  return (
    <FormActions>
      {btn(B, t("save"), state.pending)}
      {canDel &&
        btn(B, t("delete"), state.pending, () => {
          state.setConfirm(true);
        })}
      {state.confirm &&
        btn(B, t("confirm-delete"), state.pending, () => {
          void state.write(true);
        })}
    </FormActions>
  );
}
function Fields({ context, bindings, state }: Sub) {
  const [Input, Label, B, FormActions] = [
    context.component<UiInputProps>("ui.input"),
    context.component<UiFieldLabelProps>("ui.field-label"),
    context.component<UiButtonProps>("ui.button"),
    context.component<UiFormActionsProps>("ui.form-actions"),
  ];
  const toggle = () => {
    state.set((p) => ({ ...p, enabled: !p.enabled }));
  };
  return (
    <div className="grid gap-3 pb-4">
      {FIELDS.map(([k, lk]) => (
        <Label key={k} stacked className="grid gap-1">
          {labelOf(bindings, lk)}
          <Input
            disabled={state.pending}
            value={state.fields[k]}
            onChange={({ target }) => {
              state.change(k, target.value);
            }}
          />
        </Label>
      ))}
      <FormActions>
        {btn(B, labelOf(bindings, state.fields.enabled ? "enabled" : "paused"), state.pending, toggle)}
      </FormActions>
    </div>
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
