import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormFieldProps,
  UiFormLayoutProps,
  UiFormProps,
  UiInputProps,
  UiRadioGroupProps,
} from "@madarch/contract-ui";
import { LIST_FOLDERS, ServerFolderPicker } from "./folder-picker.tsx";
import { t } from "./messages.ts";
import { localized, type SourceTypeOption } from "./source-types.ts";

export type ConnectSource = (type: string, location: string) => void;

const hasFolders = (context: UiComponentContext) => context.operations.some(({ name }) => name === LIST_FOLDERS);

type Props = {
  readonly context: UiComponentContext;
  readonly types: readonly SourceTypeOption[];
  readonly busy: boolean;
  readonly fieldError: string | undefined;
  readonly setFieldError: (message: string | undefined) => void;
  readonly connect: ConnectSource;
};

type TypeProps = Pick<Props, "types" | "busy"> & {
  readonly context: UiComponentContext;
  readonly type: string;
  readonly change: (value: string) => void;
};

function TypeField({ context, types, type, busy, change }: TypeProps): ReactElement {
  const RadioGroup = context.component<UiRadioGroupProps>("ui.radio-group");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field label={t("source-type")}>
      <RadioGroup
        aria-label={t("source-type")}
        value={type}
        options={types.map((item) => ({
          value: item.id,
          label: localized(item.displayNames) || item.id,
        }))}
        onValueChange={change}
        disabled={busy}
        testId="onboarding-source-type"
      />
    </Field>
  );
}

type LocationControlProps = {
  readonly context: UiComponentContext;
  readonly id?: string;
  readonly value: string;
  readonly busy: boolean;
  readonly placeholder?: string;
  readonly "aria-invalid"?: boolean;
  readonly "aria-describedby"?: string;
  readonly change: (value: string) => void;
};

function LocationControl(props: LocationControlProps): ReactElement {
  const { context, busy, change } = props;
  const Input = context.component<UiInputProps>("ui.input");
  const [pickerOpen, setPickerOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-stretch gap-2">
      <Input
        {...(props.id !== undefined ? { id: props.id } : {})}
        className="min-w-0 flex-1"
        data-testid="onboarding-source-location"
        placeholder={props.placeholder ?? t("source-location-placeholder")}
        value={props.value}
        disabled={busy}
        {...(props["aria-describedby"] !== undefined ? { "aria-describedby": props["aria-describedby"] } : {})}
        {...(props["aria-invalid"] ? { "aria-invalid": true } : {})}
        onChange={(event) => {
          change(event.target.value);
        }}
      />
      {hasFolders(context) ? (
        <ServerFolderPicker
          context={context}
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          onSelect={(next) => {
            change(next);
            setPickerOpen(false);
          }}
          disabled={busy}
        />
      ) : null}
    </div>
  );
}

function LocationField({
  context,
  label,
  value,
  busy,
  error,
  change,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly value: string;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly change: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field
      label={label}
      placeholder={t("source-location-placeholder")}
      hint={t("source-location-hint")}
      {...(error ? { error } : {})}
    >
      <LocationControl {...{ context, value, busy, change }} />
    </Field>
  );
}

function ConnectActions({
  context,
  disabled,
}: {
  readonly context: UiComponentContext;
  readonly disabled: boolean;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" disabled={disabled}>
        {t("connect-action")}
      </Button>
    </Actions>
  );
}

export function ConnectForm({ context, types, busy, fieldError, setFieldError, connect }: Props): ReactElement {
  const [type, setType] = useState(() => types[0]?.id ?? "");
  const [location, setLocation] = useState("");
  const selected = types.find((item) => item.id === type) ?? types[0];
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  const locationLabel = localized(selected?.locationLabels) || t("source-location");
  const changeType = (next: string) => {
    setType(next);
    setFieldError(undefined);
  };
  const changeLocation = (next: string) => {
    setLocation(next);
    setFieldError(undefined);
  };
  return (
    <Form
      stacked
      focusInvalid={Boolean(fieldError) && !busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (!selected || busy) return;
        if (location.trim()) connect(selected.id, location.trim());
        else setFieldError(t("location-required"));
      }}
    >
      <Layout>
        <TypeField context={context} types={types} type={selected?.id ?? ""} busy={busy} change={changeType} />
        <LocationField
          {...{ context, busy }}
          label={locationLabel}
          value={location}
          error={fieldError}
          change={changeLocation}
        />
        <ConnectActions context={context} disabled={busy || !selected} />
      </Layout>
    </Form>
  );
}
