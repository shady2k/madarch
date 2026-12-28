import { useCallback, useEffect, useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiBadgeProps,
  UiChoiceMenuProps,
  UiComponentContext,
  UiFieldLabelProps,
  UiFormFieldProps,
  UiPageHeaderProps,
  UiInputProps,
} from "@madarch/contract-ui";
import { SECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";

type Profile = { id: string; label: string; command?: string };
type Options = {
  model: readonly { value: string; label?: string }[];
  thoughtLevel: readonly { value: string; label?: string }[];
};
const list = "ai.settings.profiles";
const options = "ai.settings.config-options";
const read = "ai.settings.policy.get";
const write = "ai.settings.policy.update";
export function AiAgentSection({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const state = useAgentSettings(context);
  if (state.initial === "loading") return <p role="status">{t("ai-loading-settings")}</p>;
  if (state.initial === "error" || state.profiles.length === 0)
    return <AgentUnavailable context={context} state={state} />;
  return (
    <section className={SECTION_CLS} data-testid="ai-agent-settings">
      <Header
        variant="section"
        title={t("ai-agent")}
        badgePosition="inline"
        badge={state.config ? <Badge variant="arch">{t("ai-connected")}</Badge> : undefined}
      />
      <AgentEnabled context={context} state={state} />
      <div className="mt-4 grid gap-5">
        <div className="grid content-start gap-2 border-t pt-3">
          <Header variant="section" title={t("ai-agent-model-group")} />
          <AgentChoices context={context} state={state} />
          <AgentCommand state={state} />
        </div>
        <div className="grid content-start gap-2 border-t pt-3">
          <Header variant="section" title={t("ai-session-limits")} />
          <AgentPolicyFields context={context} state={state} />
          <p className="text-small text-muted">{t("ai-limit-hint")}</p>
        </div>
      </div>
      <AgentActions context={context} state={state} />
    </section>
  );
}

function AgentUnavailable({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Button = context.component<UiButtonProps>("ui.button");
  const failed = state.initial === "error";
  return (
    <section className={SECTION_CLS}>
      <Header variant="section" title={t("ai-agent")} />
      <div className="mt-4 grid justify-items-start gap-3 border-t border-[var(--border-subtle)] pt-4">
        <Header variant="section" title={t(failed ? "ai-load-error" : "ai-empty-title")} />
        {!failed && <p className="max-w-xl text-small text-muted">{t("ai-empty-instructions")}</p>}
        <Button type="button" variant="outline" size="sm" onClick={state.retry}>
          {t("ai-agent-retry")}
        </Button>
      </div>
    </section>
  );
}

function AgentChoices({
  context,
  state,
}: {
  context: UiComponentContext;
  state: ReturnType<typeof useAgentSettings>;
}): ReactElement {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const { profiles, profileId, setProfileId, config, model, setModel, thought, setThought, loading } = state;
  const opts = (values: readonly { value: string; label?: string }[] = []) =>
    values.map((v) => ({ value: v.value, label: v.label ?? v.value }));
  return (
    <div className="grid gap-3 min-[901px]:grid-cols-3">
      <ProfileChoice context={context} profiles={profiles} profileId={profileId} setProfileId={setProfileId} />
      <Field label={t("ai-model")}>
        <Choice
          label={t("ai-model")}
          value={model}
          options={opts(config?.model)}
          onChange={setModel}
          className="w-full"
          {...(loading ? { loadingLabel: t("ai-loading-models") } : {})}
        />
      </Field>
      <Field label={t("ai-thought-level")}>
        <Choice
          label={t("ai-thought-level")}
          value={thought}
          options={opts(config?.thoughtLevel)}
          onChange={setThought}
          className="w-full"
          {...(loading ? { loadingLabel: t("ai-loading-levels") } : {})}
        />
      </Field>
    </div>
  );
}

function ProfileChoice({
  context,
  profiles,
  profileId,
  setProfileId,
}: Pick<ReturnType<typeof useAgentSelection>, "profiles" | "profileId" | "setProfileId"> & {
  context: UiComponentContext;
}): ReactElement {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const label = t("ai-profile");
  return (
    <Field label={label}>
      <Choice
        label={label}
        value={profileId}
        className="w-full"
        options={profiles.map((p) => ({ value: p.id, label: p.label }))}
        onChange={setProfileId}
      />
    </Field>
  );
}

type SettingsState = ReturnType<typeof useAgentSettings>;
const validLimit = (value: string) =>
  Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 2147483647;

function AgentPolicyFields({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Field className="max-[900px]:grid-cols-[minmax(0,1fr)_92px] max-[900px]:items-center" label={t("ai-timeout")}>
        <Input
          type="number"
          value={state.timeout}
          onChange={(e) => {
            state.setTimeoutValue(e.target.value);
          }}
        />
      </Field>
      <Field className="max-[900px]:grid-cols-[minmax(0,1fr)_92px] max-[900px]:items-center" label={t("ai-turns")}>
        <Input
          type="number"
          value={state.turns}
          onChange={(e) => {
            state.setTurns(e.target.value);
          }}
        />
      </Field>
    </div>
  );
}

function AgentCommand({ state }: { state: SettingsState }): ReactElement {
  const command = state.profiles.find(({ id }) => id === state.profileId)?.command ?? "";
  return (
    <p className="text-small text-muted">
      {t("ai-command")}: {command} · ACP
    </p>
  );
}

function AgentEnabled({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <Label className="flex items-center justify-between gap-3">
      {t("ai-enabled")}
      <Input
        type="checkbox"
        role="switch"
        checked={state.enabled}
        onChange={(e) => {
          state.setEnabled(e.target.checked === true);
        }}
      />
    </Label>
  );
}

const timeoutMilliseconds = (minutes: string) => Math.round(Number(minutes) * 60000);

function cannotSave(state: SettingsState) {
  return (
    state.busy ||
    state.loading ||
    !state.config ||
    !validLimit(String(timeoutMilliseconds(state.timeout))) ||
    (state.turns !== "" && !validLimit(state.turns))
  );
}

function AgentActions({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={state.busy || !state.profileId}
          onClick={() => {
            void state.check();
          }}
        >
          {t("ai-check")}
        </Button>
        <Button
          type="button"
          disabled={cannotSave(state)}
          onClick={() => {
            void state.save();
          }}
        >
          {t("save")}
        </Button>
      </div>
      {!state.loading && !state.config && <p role="alert">{t("ai-load-error")}</p>}
      {state.notice && <p role="status">{t(state.notice)}</p>}
    </>
  );
}

function usePolicyFields() {
  const [timeout, setTimeoutValue] = useState("15");
  const [turns, setTurns] = useState("100");
  const [enabled, setEnabled] = useState(false);
  return { timeout, setTimeoutValue, turns, setTurns, enabled, setEnabled };
}

type Policy = {
  profileId?: string;
  model?: string;
  thoughtLevel?: string;
  timeoutMs?: number;
  maxTurns?: number;
  enabled?: boolean;
};

function useInitialSettings(context: UiComponentContext, apply: (profiles: Profile[], policy: Policy) => void) {
  const [attempt, setAttempt] = useState(0);
  const [initial, setInitial] = useState<"loading" | "ready" | "error">("loading");
  const canRead = [list, read].every((name) => context.operations.some((o) => o.name === name));
  useEffect(() => {
    if (!canRead) return;
    setInitial("loading");
    let alive = true;
    void Promise.all([context.invoke(list, {}, context.signal), context.invoke(read, {}, context.signal)]).then(
      ([profiles, policy]) => {
        if (!alive) return;
        apply(profiles as Profile[], policy as Policy);
        setInitial("ready");
      },
      () => {
        if (alive) setInitial("error");
      },
    );
    return () => {
      alive = false;
    };
  }, [attempt, canRead, context, apply]);
  return {
    initial: canRead ? initial : "ready",
    retry: () => {
      setAttempt((n) => n + 1);
    },
  };
}

function useAgentSelection(context: UiComponentContext) {
  const fields = usePolicyFields();
  const { setTimeoutValue, setTurns, setEnabled } = fields;
  const [profiles, setProfiles] = useState<readonly Profile[]>([]);
  const [profileId, setProfileId] = useState("");
  const [model, setModel] = useState("");
  const [thought, setThought] = useState("");
  const apply = useCallback(
    (next: Profile[], p: Policy) => {
      const savedProfile = next.find(({ id }) => id === p.profileId);
      setProfiles(next);
      setProfileId((savedProfile ?? next[0])?.id ?? "");
      setTimeoutValue(String((p.timeoutMs ?? 900000) / 60000));
      setTurns(p.maxTurns === undefined ? "" : String(p.maxTurns));
      setEnabled(p.enabled === true);
      setModel(p.model ?? "");
      setThought(p.thoughtLevel ?? "");
    },
    [setTimeoutValue, setTurns, setEnabled],
  );
  const initial = useInitialSettings(context, apply);
  return {
    ...fields,
    ...initial,
    profiles,
    profileId,
    model,
    setModel,
    thought,
    setThought,
    setProfileId: (id: string) => {
      setProfileId(id);
      setModel("");
      setThought("");
    },
  };
}

function useProfileChoices(context: UiComponentContext, profileId: string) {
  const [config, setConfig] = useState<Options>();
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!profileId) return;
    let alive = true;
    setConfig(undefined);
    setLoading(true);
    void context
      .invoke(options, { profileId }, context.signal)
      .then(
        (value) => {
          if (alive) setConfig(value as Options);
        },
        () => {
          if (alive) setConfig(undefined);
        },
      )
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [context, profileId]);
  return { config, loading };
}

function useAgentActions(context: UiComponentContext, profileId: string) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    profileId: string;
    key: "ai-save-ok" | "ai-save-error" | "ai-check-ok" | "ai-check-error";
  }>();
  const run = async (action: "save" | "check", input: Record<string, unknown>) => {
    setBusy(true);
    setResult(undefined);
    try {
      await context.invoke(action === "save" ? write : "ai.settings.check-connection", input, context.signal);
      setResult({ profileId, key: action === "save" ? "ai-save-ok" : "ai-check-ok" });
    } catch {
      setResult({ profileId, key: action === "save" ? "ai-save-error" : "ai-check-error" });
    } finally {
      setBusy(false);
    }
  };
  return { busy, notice: result?.profileId === profileId ? result.key : undefined, run };
}

function selectedValue(choices: Options["model"] = [], selected: string) {
  return (choices.find(({ value }) => value === selected) ?? choices[0])?.value ?? "";
}

function useAgentSettings(context: UiComponentContext) {
  const selection = useAgentSelection(context);
  const { profileId, model, thought } = selection;
  const choices = useProfileChoices(context, profileId);
  const { busy, notice, run } = useAgentActions(context, profileId);
  return {
    ...selection,
    ...choices,
    busy,
    notice,
    check: () => run("check", { profileId }),
    save: () =>
      run("save", {
        profileId,
        enabled: selection.enabled,
        timeoutMs: timeoutMilliseconds(selection.timeout),
        maxTurns: selection.turns === "" ? null : Number(selection.turns),
        model: selectedValue(choices.config?.model, model),
        thoughtLevel: selectedValue(choices.config?.thoughtLevel, thought),
      }),
  };
}
