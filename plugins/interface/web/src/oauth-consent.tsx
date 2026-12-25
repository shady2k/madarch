import { useState, type ReactElement } from "react";
import {
  showToast,
  type UiAlertProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiFormActionsProps,
  type UiFormFieldProps,
  type UiFormProps,
  type UiInputProps,
  type UiPageHeaderProps,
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

function LoginCard({
  context,
  busy,
  onLogin,
  owner,
  configured = true,
  requiresSecret = true,
}: Parameters<typeof LoginForm>[0] & { configured?: boolean; requiresSecret?: boolean }) {
  const Card = context.component("ui.card");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  const content = !configured ? (
    <Alert variant="warning" title={t("owner-login-unavailable-title")}>
      {t("owner-login-unavailable-body")}
    </Alert>
  ) : requiresSecret ? (
    <>
      <p>{t(owner ? "owner-login-lead" : "oauth-login-lead")}</p>
      <LoginForm context={context} busy={busy} onLogin={onLogin} owner={Boolean(owner)} />
    </>
  ) : (
    <Button type="button" disabled={busy} onClick={() => onLogin?.("")}>
      {t(busy ? "loading" : "oauth-login-submit")}
    </Button>
  );
  return <Card title={t("oauth-login-title")} content={content} />;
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
        <LoginCard context={context} busy={busy} onLogin={onLogin} />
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

class OwnerLoginRequestError extends Error {
  constructor(readonly kind: "network" | "login") {
    super(kind);
  }
}

async function requestOwnerSession(secret: string | undefined) {
  let response: Response;
  try {
    response = await fetch("/api/auth/local", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(secret === undefined ? {} : { secret }),
    });
  } catch {
    throw new OwnerLoginRequestError("network");
  }
  if (!response.ok) throw new OwnerLoginRequestError("login");
  location.reload();
}

function shortBuildSha(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && /^[0-9a-f]{7,40}$/i.test(trimmed) ? trimmed.slice(0, 7).toLowerCase() : undefined;
}

const OWNER_PANEL_WIDTH = "w-full sm:w-[320px]";

function OwnerBrandMark(): ReactElement {
  return (
    <div className="flex flex-col items-center gap-4 text-center" data-testid="owner-login-brand">
      <span
        aria-hidden="true"
        data-testid="owner-login-brand-mark"
        className="flex size-16 shrink-0 items-center justify-center rounded-[var(--radius-card)] bg-action-bg text-[32px] font-bold leading-none text-action-ink"
      >
        {t("owner-login-brand-mark")}
      </span>
      <span className="text-[40px] font-semibold leading-none tracking-[-0.04em] text-ink">
        {t("owner-login-brand")}
      </span>
    </div>
  );
}

function OwnerLoginLoading({ label }: { readonly label: string }): ReactElement {
  return (
    <div
      role="status"
      data-testid="owner-login-loading"
      className="relative h-12 w-full overflow-hidden rounded-[calc(var(--radius-control)_+_2px)]"
    >
      <div className="page-loading-strip" aria-hidden="true">
        <div data-state="indeterminate" />
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

function OwnerLoginButton({
  context,
  loading,
  onClick,
}: {
  readonly context: UiComponentContext;
  readonly loading: boolean;
  readonly onClick: () => void;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className={OWNER_PANEL_WIDTH}>
      {loading ? (
        <OwnerLoginLoading label={t("loading")} />
      ) : (
        <Button type="button" size="lg" fullWidth onClick={onClick}>
          {t("oauth-login-submit")}
        </Button>
      )}
    </div>
  );
}

function OwnerLoginField({
  context,
  value,
  error,
  loading,
  onValue,
}: {
  readonly context: UiComponentContext;
  readonly value: string;
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly onValue: (value: string) => void;
}): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Field label={t("owner-login-secret")} {...(error ? { error } : {})}>
      <Input
        type="password"
        size="lg"
        value={value}
        placeholder={t("owner-login-secret")}
        autoComplete="current-password"
        disabled={loading}
        onChange={(event) => {
          onValue(event.target.value);
        }}
      />
    </Field>
  );
}

function OwnerLoginSubmit({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button type="submit" size="lg" fullWidth>
      {t("oauth-login-submit")}
    </Button>
  );
}

function OwnerLoginForm({
  context,
  loading,
  onLogin,
}: {
  readonly context: UiComponentContext;
  readonly loading: boolean;
  readonly onLogin: (secret: string) => void;
}): ReactElement {
  const Form = context.component<UiFormProps>("ui.form");
  const Actions = context.component<UiFormActionsProps>("ui.form-actions");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState<string>();
  const change = (value: string) => {
    setSecret(value);
    if (error) setError(undefined);
  };
  return (
    <Form
      stacked
      className={`!m-0 ${OWNER_PANEL_WIDTH}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (loading) return;
        const value = secret.trim();
        if (!value) {
          setError(t("owner-login-secret-required"));
          return;
        }
        setError(undefined);
        onLogin(value);
      }}
    >
      <OwnerLoginField context={context} value={secret} error={error} loading={loading} onValue={change} />
      <Actions className="w-full">
        {loading ? <OwnerLoginLoading label={t("loading")} /> : <OwnerLoginSubmit context={context} />}
      </Actions>
    </Form>
  );
}

function OwnerLoginToastSlot({
  context,
  available,
}: {
  readonly context: UiComponentContext;
  readonly available: boolean;
}): ReactElement | null {
  if (!available) return null;
  const Toast = context.component("ui.toast");
  return (
    <div className="[&_.ui-toast-viewport]:max-sm:!top-4 [&_.ui-toast-viewport]:max-sm:!right-4 [&_.ui-toast-viewport]:max-sm:!bottom-auto [&_.ui-toast-viewport]:max-sm:!left-auto">
      <Toast />
    </div>
  );
}

function OwnerLoginPanel({
  context,
  configured,
  requiresSecret,
  loading,
  onLogin,
}: {
  readonly context: UiComponentContext;
  readonly configured: boolean;
  readonly requiresSecret: boolean;
  readonly loading: boolean;
  readonly onLogin: (secret: string | undefined) => void;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  if (!configured)
    return (
      <div data-testid="owner-login-unavailable" className={OWNER_PANEL_WIDTH}>
        <Alert variant="warning" title={t("owner-login-unavailable-title")} className="w-full">
          {t("owner-login-unavailable-body")}
        </Alert>
      </div>
    );
  if (requiresSecret) return <OwnerLoginForm context={context} loading={loading} onLogin={onLogin} />;
  return (
    <OwnerLoginButton
      context={context}
      loading={loading}
      onClick={() => {
        onLogin(undefined);
      }}
    />
  );
}

function useOwnerLogin(requiresSecret: boolean): {
  readonly busy: boolean;
  readonly login: (secret: string | undefined) => void;
} {
  const [busy, setBusy] = useState(false);
  const login = (secret: string | undefined) => {
    if (busy) return;
    setBusy(true);
    void requestOwnerSession(requiresSecret ? secret : undefined).catch((failure: unknown) => {
      setBusy(false);
      const kind = failure instanceof OwnerLoginRequestError ? failure.kind : "login";
      showToast({
        variant: "alert",
        message: t(kind === "network" ? "owner-login-error-network" : "owner-login-error-login"),
      });
    });
  };
  return { busy, login };
}

function OwnerLoginFooter({ sha }: { readonly sha: string | undefined }): ReactElement {
  return (
    <footer className="flex flex-col items-center gap-3 text-center">
      <p
        data-testid="owner-login-epigraph"
        className="m-0 max-w-[420px] text-body italic text-secondary [font-family:var(--font-serif)]"
      >
        {t("owner-login-epigraph")}
      </p>
      <p className="m-0 font-mono text-meta text-muted" data-testid="owner-login-version">
        <bdi>{t("owner-login-version")}</bdi>
        {sha ? <bdi>{` · ${sha}`}</bdi> : null}
      </p>
    </footer>
  );
}

function OwnerLoginScreen({
  context,
  configured,
  requiresSecret,
  loading,
  onLogin,
  sha,
}: {
  readonly context: UiComponentContext;
  readonly configured: boolean;
  readonly requiresSecret: boolean;
  readonly loading: boolean;
  readonly onLogin: (secret: string | undefined) => void;
  readonly sha: string | undefined;
}): ReactElement {
  return (
    <main
      className="flex min-h-dvh flex-col bg-ground px-6 py-8 text-ink"
      data-testid="owner-login"
      {...(sha ? { "data-build-sha": sha } : {})}
      aria-busy={loading || undefined}
    >
      <div className="flex flex-1 flex-col items-center justify-center gap-8 py-8">
        <OwnerBrandMark />
        <div className="flex w-full flex-col items-center gap-6">
          <h1 className="m-0 text-body font-normal text-secondary">{t("owner-login-caption")}</h1>
          <OwnerLoginPanel
            context={context}
            configured={configured}
            requiresSecret={requiresSecret}
            loading={loading}
            onLogin={onLogin}
          />
        </div>
      </div>
      <OwnerLoginFooter sha={sha} />
    </main>
  );
}

export function OwnerLoginRoot({
  slots,
  configured,
  requiresSecret,
  buildSha,
  mode = "login",
}: {
  readonly slots: Slots;
  readonly configured: boolean;
  readonly requiresSecret: boolean;
  readonly buildSha?: string;
  readonly mode?: "login" | "loading";
}): ReactElement {
  const context = consentContext(slots);
  const { busy, login } = useOwnerLogin(requiresSecret);
  const loading = busy || mode === "loading";
  const sha = shortBuildSha(buildSha);
  return (
    <UiRuntimeContext.Provider value={context}>
      <OwnerLoginScreen
        context={context}
        configured={configured}
        requiresSecret={requiresSecret}
        loading={loading}
        onLogin={login}
        sha={sha}
      />
      <OwnerLoginToastSlot context={context} available={slots.components.has("ui.toast")} />
    </UiRuntimeContext.Provider>
  );
}
