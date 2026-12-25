import { useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiButtonProps,
  UiComponentContext,
  UiFormActionsProps,
  UiFormProps,
  UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { useConsentRun, useConsentState } from "./oauth-consent-client.ts";
import { ConsentDetails, LoginForm, errorText, type OAuthConsentData } from "./oauth-consent-parts.tsx";
import { UiRuntimeContext } from "./react-registry.tsx";
import type { loadSlots } from "./slots.ts";

type Slots = ReturnType<typeof loadSlots>;

function consentContext(slots: Slots): UiComponentContext {
  return {
    instanceId: "oauth-consent",
    componentId: "oauth.consent",
    operations: [],
    invoke: () => Promise.reject(new Error("Consent invocation unavailable")),
    signal: new AbortController().signal,
    renderBlock: slots.renderBlock,
    renderComponent: () => Promise.reject(new Error("Consent component unavailable")),
    component: slots.component,
  };
}

function ConsentActions({
  context,
  busy,
  onApprove,
  onDeny,
}: {
  readonly context: UiComponentContext;
  readonly busy: boolean;
  readonly onApprove?: (() => void) | undefined;
  readonly onDeny?: (() => void) | undefined;
}): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) onApprove?.();
      }}
    >
      <Actions>
        <Button type="submit" disabled={busy}>
          {busy ? t("loading") : t("oauth-approve")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            onDeny?.();
          }}
        >
          {t("oauth-deny")}
        </Button>
      </Actions>
    </Form>
  );
}

function ConsentView({
  context,
  data,
  busy,
  error,
  onLogin,
  onApprove,
  onDeny,
}: {
  readonly context: UiComponentContext;
  readonly data: OAuthConsentData;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onLogin: (code: string) => void;
  readonly onApprove: () => void;
  readonly onDeny: () => void;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Card = context.component("ui.card");
  return (
    <main className="oauth-consent mx-auto flex w-full max-w-[var(--prose)] flex-col gap-4 p-6">
      <PageHeader title={t("oauth-consent-title")} description={t("oauth-consent-lead", { client: data.clientName })} />
      {error ? (
        <Alert variant="problem" title={t("oauth-error-title")}>
          {errorText(error)}
        </Alert>
      ) : null}
      <ConsentDetails context={context} data={data} />
      {data.authenticated ? (
        <ConsentActions context={context} busy={busy} onApprove={onApprove} onDeny={onDeny} />
      ) : (
        <Card title={t("oauth-login-title")} content={<LoginForm context={context} busy={busy} onLogin={onLogin} />} />
      )}
    </main>
  );
}

function LoadingConsent({ error }: { readonly error: string | undefined }): ReactElement {
  return (
    <main className="oauth-consent mx-auto flex w-full max-w-[var(--prose)] flex-col gap-2 p-6">
      {error ? <p role="alert">{errorText(error)}</p> : <p role="status">{t("loading")}</p>}
    </main>
  );
}

function OAuthConsentApp({ context }: { readonly context: UiComponentContext }): ReactElement {
  const { state, setState, load } = useConsentState();
  const run = useConsentRun(setState, load);
  if (!state.data) return <LoadingConsent error={state.error} />;
  return (
    <ConsentView
      context={context}
      data={state.data}
      busy={state.busy}
      error={state.error}
      onLogin={(value) => {
        void run({ login_code: value });
      }}
      onApprove={() => {
        void run({ decision: "approve" });
      }}
      onDeny={() => {
        void run({ decision: "deny" });
      }}
    />
  );
}

export function OAuthConsentRoot({ slots }: { readonly slots: Slots }): ReactElement {
  const context = consentContext(slots);
  return (
    <UiRuntimeContext.Provider value={context}>
      <OAuthConsentApp context={context} />
    </UiRuntimeContext.Provider>
  );
}

export function OwnerLoginRoot({ slots }: { readonly slots: Slots }): ReactElement {
  const context = consentContext(slots);
  const Card = context.component("ui.card");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const login = (secret: string) => {
    setBusy(true);
    setFailed(false);
    void fetch("/api/auth/local", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret }),
    })
      .then((response) => {
        if (!response.ok) throw new Error("Login failed");
        location.reload();
      })
      .catch(() => {
        setFailed(true);
        setBusy(false);
      });
  };
  return (
    <UiRuntimeContext.Provider value={context}>
      <Card
        title={t("oauth-login-title")}
        content={<LoginForm context={context} busy={busy} onLogin={login} owner />}
      />
      {failed ? (
        <Alert variant="problem" title={t("oauth-error-title")}>
          {t("oauth-error-login")}
        </Alert>
      ) : null}
    </UiRuntimeContext.Provider>
  );
}
