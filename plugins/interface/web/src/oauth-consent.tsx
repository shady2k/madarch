import { useEffect, useState, type ReactElement } from "react";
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
  type UiPageLoadingProps,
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

export function CloseButton({
  context,
  label,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly label?: string;
  readonly onClose?: (() => void) | undefined;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label ?? t("oauth-close")}
      onClick={() => onClose?.()}
    >
      ×
    </Button>
  );
}

function ConsentHeading({
  context,
  data,
  surface,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly data: OAuthConsentData;
  readonly surface: "page" | "modal";
  readonly onClose?: (() => void) | undefined;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="flex items-start justify-between gap-2">
      <PageHeader title={t("oauth-consent-title")} description={t("oauth-consent-lead", { client: data.clientName })} />
      {surface === "modal" ? <CloseButton context={context} onClose={onClose} /> : null}
    </div>
  );
}
function ConsentError({
  context,
  error,
}: {
  readonly context: UiComponentContext;
  readonly error: string;
}): ReactElement {
  const Alert = context.component<UiAlertProps>("ui.alert");
  return (
    <Alert variant="problem" title={t("oauth-error-title")}>
      {errorText(error)}
    </Alert>
  );
}
function ConsentView({
  context,
  data,
  busy,
  error,
  toastAvailable,
  surface = "page",
  onLogin,
  onApprove,
  onDeny,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly data: OAuthConsentData;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly toastAvailable?: boolean;
  readonly surface?: "page" | "modal";
  readonly onLogin: (code: string) => void;
  readonly onApprove: () => void;
  readonly onDeny: () => void;
  readonly onClose?: (() => void) | undefined;
}): ReactElement {
  return (
    <main
      className="oauth-consent mx-auto flex w-full max-w-[var(--prose)] flex-col gap-4 p-6"
      data-surface={surface}
      {...(surface === "modal" ? { role: "dialog", "aria-modal": true } : {})}
    >
      <ConsentHeading context={context} data={data} surface={surface} onClose={onClose} />
      {error && !toastAvailable ? <ConsentError context={context} error={error} /> : null}
      <ConsentDetails context={context} data={data} />
      {data.authenticated ? (
        <ConsentActions context={context} busy={busy} onApprove={onApprove} onDeny={onDeny} />
      ) : (
        <LoginCard context={context} busy={busy} onLogin={onLogin} />
      )}
    </main>
  );
}

function LoadingConsent({
  context,
  error,
  toastAvailable,
}: {
  readonly context: UiComponentContext;
  readonly error: string | undefined;
  readonly toastAvailable?: boolean;
}): ReactElement {
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  return (
    <main className="oauth-consent relative mx-auto flex w-full max-w-[var(--prose)] flex-col gap-2 p-6">
      {error ? (
        toastAvailable ? null : (
          <p role="alert">{errorText(error)}</p>
        )
      ) : (
        <PageLoading label={t("loading")} variant="strip" />
      )}
    </main>
  );
}

function ConsentToast({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Toast = context.component("ui.toast");
  return (
    <div className="owner-login-toast">
      <Toast />
    </div>
  );
}

function OAuthConsentApp({
  context,
  toastAvailable,
  surface,
  onClose,
}: {
  readonly context: UiComponentContext;
  readonly toastAvailable: boolean;
  readonly surface: "page" | "modal";
  readonly onClose?: (() => void) | undefined;
}): ReactElement {
  const { state, setState, load } = useConsentState();
  const run = useConsentRun(setState, load);
  useEffect(() => {
    if (state.error && toastAvailable) showToast({ variant: "alert", message: errorText(state.error) });
  }, [state.error, toastAvailable]);
  if (!state.data) return <LoadingConsent context={context} error={state.error} toastAvailable={toastAvailable} />;
  return (
    <ConsentView
      context={context}
      data={state.data}
      busy={state.busy}
      error={state.error}
      toastAvailable={toastAvailable}
      surface={surface}
      onClose={onClose}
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

function usePreloadedError(error: string | undefined, toastAvailable: boolean) {
  useEffect(() => {
    if (error && toastAvailable) showToast({ variant: "alert", message: errorText(error) });
  }, [error, toastAvailable]);
}

function useConsentEffects(error: string | undefined, toastAvailable: boolean) {
  useEffect(() => {
    if (typeof document !== "undefined") document.title = t("oauth-consent-page-title");
  }, []);
  usePreloadedError(error, toastAvailable);
}

export interface OAuthConsentProps {
  readonly slots: Slots;
  readonly flow?: "authorize" | "device";
  readonly surface?: "page" | "modal";
  readonly data?: OAuthConsentData;
  readonly busy?: boolean;
  readonly error?: string;
  readonly onLogin?: (code: string) => void;
  readonly onApprove?: () => void;
  readonly onDeny?: () => void;
  readonly onClose?: () => void;
}

export function OAuthConsent({
  slots,
  flow = "authorize",
  surface = "page",
  data,
  busy = false,
  error,
  onLogin,
  onApprove,
  onDeny,
  onClose,
}: OAuthConsentProps): ReactElement {
  const context = consentContext(slots);
  const toastAvailable = slots.components.has("ui.toast");
  useConsentEffects(error, toastAvailable);
  const content = data ? (
    <ConsentView
      context={context}
      data={data}
      busy={busy}
      error={error}
      toastAvailable={toastAvailable}
      surface={surface}
      onClose={onClose}
      onLogin={(value) => onLogin?.(value)}
      onApprove={() => onApprove?.()}
      onDeny={() => onDeny?.()}
    />
  ) : (
    <OAuthConsentApp context={context} toastAvailable={toastAvailable} surface={surface} onClose={onClose} />
  );
  return (
    <UiRuntimeContext.Provider value={context}>
      <div data-flow={flow} data-surface={surface}>
        {content}
        {toastAvailable ? <ConsentToast context={context} /> : null}
      </div>
    </UiRuntimeContext.Provider>
  );
}

export function OAuthConsentRoot({ slots }: { readonly slots: Slots }): ReactElement {
  return <OAuthConsent slots={slots} flow="authorize" surface="page" />;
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

const OWNER_PANEL_WIDTH = "owner-login-panel";

function OwnerBrandMark(): ReactElement {
  return (
    <div className="owner-login-brand" data-testid="owner-login-brand">
      <span aria-hidden="true" data-testid="owner-login-brand-mark" className="owner-login-brand-mark">
        {t("owner-login-brand-mark")}
      </span>
      <span className="owner-login-brand-name">{t("owner-login-brand")}</span>
    </div>
  );
}

function OwnerLoginLoading({
  context,
  label,
}: {
  readonly context: UiComponentContext;
  readonly label: string;
}): ReactElement {
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  return (
    <div role="status" data-testid="owner-login-loading" className="owner-login-loading">
      <PageLoading label={label} variant="strip" />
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
        <OwnerLoginLoading context={context} label={t("loading")} />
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

function submitOwnerSecret(
  secret: string,
  loading: boolean,
  setError: (msg: string | undefined) => void,
  onLogin: (secret: string) => void,
): void {
  if (loading) return;
  const value = secret.trim();
  if (!value) {
    setError(t("owner-login-secret-required"));
    return;
  }
  setError(undefined);
  onLogin(value);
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
      className={`${OWNER_PANEL_WIDTH} owner-login-form`}
      onSubmit={(event) => {
        event.preventDefault();
        submitOwnerSecret(secret, loading, setError, onLogin);
      }}
    >
      <OwnerLoginField context={context} value={secret} error={error} loading={loading} onValue={change} />
      <Actions className="owner-login-actions">
        {loading ? (
          <OwnerLoginLoading context={context} label={t("loading")} />
        ) : (
          <OwnerLoginSubmit context={context} />
        )}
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
    <div className="owner-login-toast">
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
        <Alert variant="warning" title={t("owner-login-unavailable-title")}>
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
    <footer className="owner-login-footer">
      <p data-testid="owner-login-epigraph" className="owner-login-epigraph">
        {t("owner-login-epigraph")}
      </p>
      <p className="owner-login-version" data-testid="owner-login-version">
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
      className="owner-login"
      data-testid="owner-login"
      {...(sha ? { "data-build-sha": sha } : {})}
      aria-busy={loading || undefined}
    >
      <div className="owner-login-center">
        <OwnerBrandMark />
        <div className="owner-login-main">
          <h1 className="owner-login-caption">{t("owner-login-caption")}</h1>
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
