import { useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormLayoutProps,
  UiFormProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import type { SourceTypeOption } from "./source-types.ts";
import { ConnectFields, type ConnectState } from "./connect-fields.tsx";

type ConnectSource = (type: string, location: string) => void;

type Props = {
  readonly context: UiComponentContext;
  readonly types: readonly SourceTypeOption[];
  readonly busy: boolean;
  readonly failed: boolean;
  readonly connect: ConnectSource;
};

function submitConnect(
  selected: SourceTypeOption | undefined,
  location: string,
  busy: boolean,
  connect: ConnectSource,
): void {
  const value = location.trim();
  if (selected && value && !busy) connect(selected.id, value);
}

function initialType(types: readonly SourceTypeOption[]): string {
  return types[0]?.id ?? "";
}

function selectedType(types: readonly SourceTypeOption[], type: string): SourceTypeOption | undefined {
  return types.find((item) => item.id === type) ?? types[0];
}

function connectSubmit(
  event: { preventDefault: () => void },
  selected: SourceTypeOption | undefined,
  location: string,
  busy: boolean,
  connect: ConnectSource,
  setSubmitted: (value: boolean) => void,
) {
  event.preventDefault();
  setSubmitted(true);
  submitConnect(selected, location, busy, connect);
}

function useConnectState(types: readonly SourceTypeOption[]): ConnectState {
  const [type, setType] = useState(() => initialType(types));
  const [location, setLocation] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const selected = selectedType(types, type);
  const reset = () => {
    setLocation("");
    setSubmitted(false);
  };
  return { selected, location, submitted, setType, setLocation, setSubmitted, reset };
}

function ConnectSubmit({
  context,
  busy,
  selected,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly selected: SourceTypeOption | undefined;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Actions>
      <Button type="submit" disabled={busy || !selected}>
        {t("connect-action")}
      </Button>
    </Actions>
  );
}

export function ConnectForm({ context, types, busy, failed, connect }: Props): ReactElement {
  const state = useConnectState(types);
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const submit = (event: { preventDefault: () => void }) => {
    connectSubmit(event, state.selected, state.location, busy, connect, state.setSubmitted);
  };
  return (
    <>
      {failed ? <Alert variant="problem">{t("access-error")}</Alert> : null}
      <Form stacked onSubmit={submit}>
        <Layout>
          <ConnectFields context={context} types={types} state={state} busy={busy} />
          <ConnectSubmit context={context} busy={busy} selected={state.selected} />
        </Layout>
      </Form>
    </>
  );
}
