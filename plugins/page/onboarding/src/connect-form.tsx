import { useState, type ReactElement } from "react";
import {
  LIST_SERVER_FOLDERS,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormLayoutProps,
  type UiFormProps,
  type UiInputProps,
  type UiRadioGroupProps,
} from "@madarch/contract-ui";
import { ServerFolderPicker } from "./folder-picker.tsx";
import { t } from "./messages.ts";
import { localized, type SourceTypeOption } from "./source-types.ts";

export type ConnectSourceInput = {
  readonly type: string;
  readonly location: string;
  readonly name?: string;
  readonly typeLabel: string;
};

export type ConnectSource = (input: ConnectSourceInput) => void;

const hasFolders = (context: UiComponentContext) => context.operations.some(({ name }) => name === LIST_SERVER_FOLDERS);

type Props = {
  readonly context: UiComponentContext;
  readonly types: readonly SourceTypeOption[];
  readonly busy: boolean;
  readonly fieldError: string | undefined;
  readonly setFieldError: (message: string | undefined) => void;
  readonly connect: ConnectSource;
  readonly onSkip: () => void;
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
      <div className="ui-onboarding-type-group">
        <RadioGroup
          aria-label={t("source-type")}
          orientation="horizontal"
          value={type}
          options={types.map((item) => ({
            value: item.id,
            label: localized(item.displayNames) || item.id,
          }))}
          onValueChange={change}
          disabled={busy}
          testId="onboarding-source-type"
        />
      </div>
    </Field>
  );
}

type NameFieldProps = {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly busy: boolean;
  readonly change: (value: string) => void;
};

function NameField({ context, value, busy, change }: NameFieldProps): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field label={t("source-name")}>
      <Input
        data-testid="onboarding-source-name"
        placeholder={t("source-name-placeholder")}
        value={value}
        disabled={busy}
        onChange={(event) => {
          change(event.target.value);
        }}
      />
    </Field>
  );
}

type LocationControlProps = {
  readonly context: UiComponentContext;
  readonly id?: string;
  readonly value: string;
  readonly busy: boolean;
  readonly remote: boolean;
  readonly placeholder?: string;
  readonly "aria-invalid"?: boolean;
  readonly "aria-describedby"?: string;
  readonly change: (value: string) => void;
};

function LocationControl(props: LocationControlProps): ReactElement {
  const { context, busy, remote, change } = props;
  const Input = context.component<UiInputProps>("ui.input");
  const [pickerOpen, setPickerOpen] = useState(false);
  return (
    <div className="ui-onboarding-location-row">
      <Input
        {...(props.id !== undefined ? { id: props.id } : {})}
        className="ui-onboarding-location-input min-w-0 flex-1 font-mono"
        data-testid="onboarding-source-location"
        placeholder={
          props.placeholder ?? (remote ? "https://example.org/team/repo.git" : t("source-location-placeholder"))
        }
        value={props.value}
        disabled={busy}
        {...(props["aria-describedby"] !== undefined ? { "aria-describedby": props["aria-describedby"] } : {})}
        {...(props["aria-invalid"] ? { "aria-invalid": true } : {})}
        onChange={(event) => {
          change(event.target.value);
        }}
      />
      {!remote && hasFolders(context) ? (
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
  hint,
  remote,
  value,
  busy,
  error,
  change,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
  readonly hint: string;
  readonly remote: boolean;
  readonly value: string;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly change: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field
      label={label}
      placeholder={remote ? "https://example.org/team/repo.git" : t("source-location-placeholder")}
      hint={hint}
      {...(error ? { error } : {})}
    >
      <LocationControl {...{ context, value, busy, remote, change }} />
    </Field>
  );
}

function ConnectActions({
  context,
  disabled,
  onSkip,
}: {
  readonly context: UiComponentContext;
  readonly disabled: boolean;
  readonly onSkip: () => void;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions className="ui-onboarding-footer">
      <Button type="submit" disabled={disabled}>
        {t("connect-action")}
      </Button>
      <Button type="button" variant="outline" disabled={disabled} onClick={onSkip}>
        {t("skip")}
      </Button>
    </Actions>
  );
}

function selectedTypeMeta(selected: SourceTypeOption | undefined) {
  if (!selected) {
    return {
      typeLabel: "",
      locationLabel: t("source-location"),
      locationHint: t("source-location-hint"),
      remote: false,
    };
  }
  const remote = Boolean(selected.supportsRemote);
  return {
    typeLabel: localized(selected.displayNames) || selected.id,
    locationLabel: localized(selected.locationLabels) || t("source-location"),
    locationHint: t(remote ? "source-location-hint-remote" : "source-location-hint"),
    remote,
  };
}

function submitConnect(
  type: string,
  location: string,
  name: string,
  typeLabel: string,
  setFieldError: (message: string | undefined) => void,
  connect: ConnectSource,
): void {
  const trimmedLocation = location.trim();
  if (!trimmedLocation) {
    setFieldError(t("location-required"));
    return;
  }
  const trimmedName = name.trim();
  connect({ type, location: trimmedLocation, ...(trimmedName ? { name: trimmedName } : {}), typeLabel });
}

type ConnectFieldsProps = Pick<Props, "context" | "types" | "busy" | "fieldError" | "setFieldError"> & {
  readonly selectedId: string;
  readonly name: string;
  readonly location: string;
  readonly meta: ReturnType<typeof selectedTypeMeta>;
  readonly setType: (value: string) => void;
  readonly setName: (value: string) => void;
  readonly setLocation: (value: string) => void;
};

function ConnectFields(props: ConnectFieldsProps): ReactElement {
  const { context, types, busy, fieldError, setFieldError, selectedId, meta } = props;
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  return (
    <Layout>
      <TypeField
        context={context}
        types={types}
        type={selectedId}
        busy={busy}
        change={(next) => {
          props.setType(next);
          setFieldError(undefined);
        }}
      />
      <NameField context={context} value={props.name} busy={busy} change={props.setName} />
      <LocationField
        context={context}
        label={meta.locationLabel}
        hint={meta.locationHint}
        remote={meta.remote}
        value={props.location}
        busy={busy}
        error={fieldError}
        change={(next) => {
          props.setLocation(next);
          setFieldError(undefined);
        }}
      />
    </Layout>
  );
}

export function ConnectForm(props: Props): ReactElement {
  const { context, types, busy, fieldError, setFieldError, connect, onSkip } = props;
  const [type, setType] = useState(() => types[0]?.id ?? "");
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const selected = types.find((item) => item.id === type) ?? types[0];
  const selectedId = selected?.id ?? type;
  const meta = selectedTypeMeta(selected);
  const Form = context.component<UiFormProps>("ui.form");
  return (
    <Form
      className="ui-onboarding-form"
      onSubmit={(event) => {
        event.preventDefault();
        submitConnect(selectedId, location, name, meta.typeLabel, setFieldError, connect);
      }}
    >
      <ConnectFields
        {...{ context, types, busy, fieldError, setFieldError, selectedId, name, location, meta }}
        {...{ setType, setName, setLocation }}
      />
      <ConnectActions context={context} disabled={busy || !selected} onSkip={onSkip} />
    </Form>
  );
}
