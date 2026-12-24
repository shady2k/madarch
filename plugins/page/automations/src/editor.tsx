import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormFieldProps,
  UiFormLayoutProps,
  UiFormProps,
  UiInputProps,
  UiSheetProps,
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
  const [B, ActionsGroup] = [
    context.component<UiButtonProps>("ui.button"),
    context.component<UiFormActionsProps>("ui.form-actions"),
  ];
  const canDel = Boolean(state.id && available(context, bindings.operations?.rule?.delete));
  const toggle = () => {
    state.set((p) => ({ ...p, enabled: !p.enabled }));
  };
  return (
    <ActionsGroup>
      {btn(B, t("save"), state.pending)}
      {btn(B, labelOf(bindings, state.fields.enabled ? "enabled" : "paused"), state.pending, toggle)}
      {canDel &&
        btn(B, t("delete"), state.pending, () => {
          state.setConfirm(true);
        })}
      {state.confirm &&
        btn(B, t("confirm-delete"), state.pending, () => {
          void state.write(true);
        })}
    </ActionsGroup>
  );
}
const fieldMeta = (key: string): { readonly placeholder: string; readonly hint: string } => {
  if (key === "name") return { placeholder: t("name-placeholder"), hint: t("name-hint") };
  if (key === "topic") return { placeholder: t("topic-placeholder"), hint: t("topic-hint") };
  if (key === "cron") return { placeholder: t("cron-example-value"), hint: t("cron-example") };
  if (key === "zone") return { placeholder: t("zone-placeholder"), hint: t("zone-hint") };
  if (key === "operation") return { placeholder: t("operation-placeholder"), hint: t("operation-hint") };
  return { placeholder: t("input-placeholder"), hint: t("input-hint") };
};
function inputError(value: string): string | undefined {
  if (!value.trim()) return undefined;
  try {
    JSON.parse(value);
    return undefined;
  } catch {
    return t("invalid-json");
  }
}
function Fields({ context, bindings, state }: Sub) {
  const [Input, Field] = [
    context.component<UiInputProps>("ui.input"),
    context.component<UiFormFieldProps>("ui.form-field"),
  ];
  return (
    <>
      {FIELDS.map(([k, lk]) => {
        const meta = fieldMeta(k);
        const error = k === "input" ? inputError(state.fields.input) : undefined;
        return (
          <Field
            key={k}
            label={labelOf(bindings, lk)}
            placeholder={meta.placeholder}
            hint={meta.hint}
            {...(error !== undefined ? { error } : {})}
          >
            <Input
              disabled={state.pending}
              value={state.fields[k]}
              onChange={({ target }) => {
                state.change(k, target.value);
              }}
            />
          </Field>
        );
      })}
    </>
  );
}
export function RuleEditor(props: Props) {
  const { context, bindings, close } = props;
  const state = useEditor(props);
  const [Sheet, Alert, Form, Layout] = [
    context.component<UiSheetProps>("ui.sheet"),
    context.component<UiAlertProps>("ui.alert"),
    context.component<UiFormProps>("ui.form"),
    context.component<UiFormLayoutProps>("ui.form-layout"),
  ];
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={state.id ? t("edit") : t("create")}
      closeLabel={t("close")}
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <Form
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
    </Sheet>
  );
}
