import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormFieldProps,
  UiFormLayoutProps,
  UiFormProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

export interface OAuthConsentData {
  readonly clientName: string;
  readonly actions: readonly string[];
  readonly types: readonly string[];
  readonly workspaceId: string;
  readonly resource: string;
  readonly authenticated: boolean;
  readonly principalId?: string;
}

function actionLabel(action: string): string {
  switch (action) {
    case "read":
      return t("oauth-action-read");
    case "create":
      return t("oauth-action-create");
    case "update":
      return t("oauth-action-update");
    case "delete":
      return t("oauth-action-delete");
    default:
      return action;
  }
}

export function errorText(code: string | undefined): string {
  switch (code) {
    case "login_failed":
      return t("oauth-error-login");
    case "login_required":
      return t("oauth-error-login-required");
    case "access_denied":
      return t("oauth-error-denied");
    case "invalid_request":
    case "invalid_client":
    case "invalid_target":
    case "unsupported_response_type":
      return t("oauth-error-invalid");
    default:
      return t("oauth-error-generic");
  }
}

type SubmitLike = { readonly preventDefault: () => void };
type ValueEvent = { readonly target: { readonly value: string } };
function codeHandler(setCode: (value: string) => void): (event: ValueEvent) => void {
  return (event) => {
    setCode(event.target.value);
  };
}
function submitLogin(event: SubmitLike, busy: boolean, code: string, onLogin?: (code: string) => void): void {
  event.preventDefault();
  if (!busy && code.trim()) onLogin?.(code.trim());
}

function RightsList({ label, values }: { readonly label: string; readonly values: readonly string[] }): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <p className="m-0 font-medium">{label}</p>
      <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
        {values.length ? (
          values.map((value) => (
            <li key={value} className="rounded-[var(--radius-row)] border border-line px-2 py-0.5">
              {value}
            </li>
          ))
        ) : (
          <li>—</li>
        )}
      </ul>
    </div>
  );
}

export function LoginForm({
  context,
  busy,
  onLogin,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly onLogin?: ((code: string) => void) | undefined;
}): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const Layout = context.component<UiFormLayoutProps>("ui.form-layout");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Input = context.component<UiInputProps>("ui.input");
  const Button = context.component<UiButtonProps>("ui.button");
  const [code, setCode] = useState("");
  return (
    <Form
      onSubmit={(event) => {
        submitLogin(event, busy, code, onLogin);
      }}
    >
      <Layout>
        <Field label={t("oauth-login-code")} placeholder={t("oauth-login-code")} hint={t("oauth-login-hint")}>
          <Input value={code} onChange={codeHandler(setCode)} autoComplete="off" />
        </Field>
        <Actions>
          <Button type="submit" disabled={busy || !code.trim()}>
            {busy ? t("loading") : t("oauth-login-submit")}
          </Button>
        </Actions>
      </Layout>
    </Form>
  );
}

export function ConsentDetails({
  context,
  data,
}: {
  readonly context: UiComponentContext;
  readonly data: OAuthConsentData;
}): ReactElement {
  const Card = context.component("ui.card");
  return (
    <Card
      title={t("oauth-request-title")}
      content={
        <div className="flex flex-col gap-2 text-small">
          <p className="m-0">
            {t("oauth-client")}: <strong>{data.clientName}</strong>
          </p>
          <p className="m-0">
            {t("oauth-workspace")}: <strong>{data.workspaceId}</strong>
          </p>
          <p className="m-0 break-words">
            {t("oauth-graph")}: <strong>{data.resource}</strong>
          </p>
          {data.principalId ? (
            <p className="m-0">
              {t("oauth-principal")}: {data.principalId}
            </p>
          ) : null}
          <RightsList label={t("oauth-actions")} values={data.actions.map(actionLabel)} />
          <RightsList label={t("oauth-types")} values={data.types} />
        </div>
      }
    />
  );
}
