import { useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormProps,
  UiInputProps,
  UiPageLoadingProps,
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

function LoginSubmitActions({
  context,
  busy,
  empty,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly empty: boolean;
}): ReactElement {
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  return (
    <>
      {busy ? <PageLoading label={t("loading")} variant="strip" /> : null}
      <Actions>
        <Button type="submit" disabled={busy || empty}>
          {t("oauth-login-submit")}
        </Button>
      </Actions>
    </>
  );
}

export function LoginForm({
  context,
  busy,
  onLogin,
  owner = false,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly owner?: boolean;
  readonly onLogin?: ((code: string) => void) | undefined;
}): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const Input = context.component<UiInputProps>("ui.input");
  const [code, setCode] = useState("");
  const label = t(owner ? "owner-login-secret" : "oauth-login-code");
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && code.trim()) onLogin?.(code.trim());
      }}
    >
      <Input
        type={owner ? "password" : "text"}
        value={code}
        onChange={(event) => {
          setCode(event.target.value);
        }}
        aria-label={label}
        placeholder={label}
        autoComplete="off"
      />
      <LoginSubmitActions context={context} busy={busy} empty={!code.trim()} />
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
