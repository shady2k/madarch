import type { ReactElement } from "react";
import type {
  UiChoiceMenuProps,
  UiComponentContext,
  UiFormFieldProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { localized, type SourceTypeOption } from "./source-types.ts";

export type ConnectState = {
  readonly selected: SourceTypeOption | undefined;
  readonly location: string;
  readonly submitted: boolean;
  readonly setType: (value: string) => void;
  readonly setLocation: (value: string) => void;
  readonly setSubmitted: (value: boolean) => void;
  readonly reset: () => void;
};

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
  readonly error?: string;
  readonly change: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field
      label={label}
      placeholder={t("source-location-placeholder")}
      hint={t("source-location-hint")}
      {...(error !== undefined ? { error } : {})}
    >
      <Input
        data-testid="onboarding-source-location"
        value={value}
        disabled={busy}
        onChange={(event) => {
          change(event.target.value);
        }}
      />
    </Field>
  );
}

function locationLabelFor(selected: SourceTypeOption | undefined): string {
  return localized(selected?.locationLabels) || t("source-location");
}

function locationErrorFor(submitted: boolean, location: string): string | undefined {
  return submitted && location.trim() === "" ? t("source-location-required") : undefined;
}

function TypeField({
  context,
  types,
  selected,
  busy,
  choose,
  reset,
}: {
  readonly context: UiComponentContext;
  readonly types: readonly SourceTypeOption[];
  readonly selected: SourceTypeOption | undefined;
  readonly busy: boolean;
  readonly choose: (type: string) => void;
  readonly reset: () => void;
}): ReactElement {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field label={t("source-type")}>
      <Choice
        label={t("source-type")}
        value={selected?.id ?? ""}
        options={types.map((item) => ({
          value: item.id,
          label: localized(item.displayNames) || item.id,
        }))}
        onChange={(next) => {
          choose(next);
          reset();
        }}
        testId="onboarding-source-type"
        {...(busy ? { disabledReason: t("working") } : {})}
      />
    </Field>
  );
}

export function ConnectFields({
  context,
  types,
  state,
  busy,
}: {
  readonly context: UiComponentContext;
  readonly types: readonly SourceTypeOption[];
  readonly state: ConnectState;
  readonly busy: boolean;
}): ReactElement {
  const locationError = locationErrorFor(state.submitted, state.location);
  return (
    <>
      <TypeField
        context={context}
        types={types}
        selected={state.selected}
        busy={busy}
        choose={state.setType}
        reset={state.reset}
      />
      <LocationField
        context={context}
        label={locationLabelFor(state.selected)}
        value={state.location}
        busy={busy}
        {...(locationError !== undefined ? { error: locationError } : {})}
        change={state.setLocation}
      />
    </>
  );
}
