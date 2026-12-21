import {
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormProps,
  type UiFieldLabelProps,
  type UiInputProps,
  type UiSheetProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { available } from "./rows.tsx";
import { useEditor, type Props } from "./editor-model.ts";

export function RuleEditor(props: Props) {
  const { context, close } = props;
  const state = useEditor(props);
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Form = context.component<UiFormProps>("ui.form");
  return (
    <Sheet
      open
      side="right"
      variant="detail"
      title={state.id ? t("edit") : t("create")}
      closeLabel={t("close")}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Form
        onSubmit={(event) => {
          event.preventDefault();
          void state.write(false);
        }}
      >
        <Fields context={context} state={state} />
        {state.failed && <Alert variant="problem">{t("write-error")}</Alert>}
        <Actions context={context} state={state} />
      </Form>
    </Sheet>
  );
}

function Actions({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useEditor>;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={state.pending}>
        {t("save")}
      </Button>
      {state.id && available(context, "automation.rule.delete") && (
        <Button
          type="button"
          variant="outline"
          disabled={state.pending}
          onClick={() => {
            state.setConfirm(true);
          }}
        >
          {t("delete")}
        </Button>
      )}
      {state.confirm && (
        <Button
          type="button"
          variant="outline"
          disabled={state.pending}
          onClick={() => {
            void state.write(true);
          }}
        >
          {t("confirm-delete")}
        </Button>
      )}
    </div>
  );
}

const fields = () =>
  [
    ["name", t("name")],
    ["topic", t("topic")],
    ["cron", t("cron")],
    ["zone", t("time-zone")],
    ["operation", t("operation")],
    ["input", t("input")],
  ] as const;

function Fields({
  context,
  state,
}: {
  readonly context: UiComponentContext;
  readonly state: ReturnType<typeof useEditor>;
}) {
  const Input = context.component<UiInputProps>("ui.input");
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="grid gap-3 pb-4">
      {fields().map(([key, label]) => (
        <Label key={key} stacked className="grid gap-1">
          {label}
          <Input
            disabled={state.pending}
            value={state.fields[key]}
            onChange={({ target }) => {
              state.change(key, target.value);
            }}
          />
        </Label>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={state.pending}
        onClick={() => {
          state.set((previous) => ({ ...previous, enabled: !previous.enabled }));
        }}
      >
        {state.fields.enabled ? t("enabled") : t("paused")}
      </Button>
    </div>
  );
}
