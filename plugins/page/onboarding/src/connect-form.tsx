import { useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiChoiceMenuProps,
  UiComponentContext,
  UiFieldLabelProps,
  UiFormProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { localized, type SourceTypeOption } from "./source-types.ts";

export type ConnectSource = (type: string, location: string) => void;

type Props = {
  readonly context: UiComponentContext;
  readonly types: readonly SourceTypeOption[];
  readonly busy: boolean;
  readonly failed: boolean;
  readonly connect: ConnectSource;
};

type TypeProps = Omit<Props, "context" | "failed" | "connect"> & {
  readonly context: UiComponentContext;
  readonly type: string;
  readonly change: (value: string) => void;
};

function TypeField({ context, types, type, busy, change }: TypeProps): ReactElement {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  return (
    <Label stacked>
      {t("source-type")}
      <Choice
        label={t("source-type")}
        labelled
        value={type}
        options={types.map((item) => ({
          value: item.id,
          label: localized(item.displayNames) || item.id,
        }))}
        onChange={change}
        testId="onboarding-source-type"
        {...(busy ? { disabledReason: t("working") } : {})}
      />
    </Label>
  );
}

function LocationField({
  context,
  label,
  value,
  busy,
  change,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly value: string;
  readonly busy: boolean;
  readonly change: (value: string) => void;
}): ReactElement {
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Label stacked>
      {label}
      <Input
        data-testid="onboarding-source-location"
        value={value}
        disabled={busy}
        onChange={(event) => {
          change(event.target.value);
        }}
      />
    </Label>
  );
}

function submitConnect(
  selected: SourceTypeOption | undefined,
  location: string,
  busy: boolean,
  connect: ConnectSource,
): void {
  const value = location.trim();
  if (selected && value && !busy) connect(selected.id, value);
}

function canSubmit(selected: SourceTypeOption | undefined, location: string, busy: boolean): boolean {
  return !busy && Boolean(selected) && location.trim().length > 0;
}

export function ConnectForm({ context, types, busy, failed, connect }: Props): ReactElement {
  const [type, setType] = useState(() => types[0]?.id ?? "");
  const [location, setLocation] = useState("");
  const selected = types.find((item) => item.id === type) ?? types[0];
  const [Form, Button, Alert] = [
    context.component<UiFormProps>("ui.form"),
    context.component<UiButtonProps>("ui.button"),
    context.component<UiAlertProps>("ui.alert"),
  ];
  const locationLabel = localized(selected?.locationLabels) || t("source-location");
  return (
    <>
      {failed ? <Alert variant="problem">{t("access-error")}</Alert> : null}
      <Form
        stacked
        onSubmit={(event) => {
          event.preventDefault();
          submitConnect(selected, location, busy, connect);
        }}
      >
        <TypeField context={context} types={types} type={selected?.id ?? ""} busy={busy} change={setType} />
        <LocationField context={context} label={locationLabel} value={location} busy={busy} change={setLocation} />
        <Button type="submit" disabled={!canSubmit(selected, location, busy)}>
          {t("connect-action")}
        </Button>
      </Form>
    </>
  );
}
