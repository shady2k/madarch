import { useEffect, useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiChoiceMenuProps,
  UiComponentContext,
  UiFormFieldProps,
  UiPageHeaderProps,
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
  const Button = context.component<UiButtonProps>("ui.button");
  const state = useAgentSettings(context);
  if (state.profiles.length === 0)
    return (
      <section className={SECTION_CLS}>
        <Header variant="section" title={t("ai-agent")} />
        <p className="text-small text-muted">{t("ai-agent-unconfigured")}</p>
        <Button type="button" variant="outline" size="sm" onClick={state.retry}>
          {t("ai-agent-retry")}
        </Button>
      </section>
    );
  return (
    <section className={SECTION_CLS} data-testid="ai-agent-settings">
      <Header variant="section" title={t("ai-agent")} description={t("ai-agent-desc")} />
      <div className="flex flex-col gap-3">
        <AgentChoices context={context} state={state} />
        <Button
          type="button"
          variant="default"
          size="default"
          disabled={state.loading || state.saving}
          onClick={() => {
            void state.save();
          }}
        >
          {t("save")}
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
    <>
      <ProfileChoice context={context} profiles={profiles} profileId={profileId} setProfileId={setProfileId} />
      <Field label={t("ai-model")}>
        <Choice
          label={t("ai-model")}
          value={model}
          options={opts(config?.model)}
          onChange={setModel}
          disabledReason={loading ? t("ai-loading-models") : null}
        />
      </Field>
      <Field label={t("ai-thought-level")}>
        <Choice
          label={t("ai-thought-level")}
          value={thought}
          options={opts(config?.thoughtLevel)}
          onChange={setThought}
          disabledReason={loading ? t("ai-loading-levels") : null}
        />
      </Field>
    </>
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
        options={profiles.map((p) => ({ value: p.id, label: p.label }))}
        onChange={setProfileId}
      />
    </Field>
  );
}

function useAgentSelection(context: UiComponentContext) {
  const [profiles, setProfiles] = useState<readonly Profile[]>([]);
  const [profileId, setProfileId] = useState("");
  const [model, setModel] = useState("");
  const [thought, setThought] = useState("");
  const [attempt, setAttempt] = useState(0);
  const canRead = context.operations.some((o) => o.name === list) && context.operations.some((o) => o.name === read);
  useEffect(() => {
    if (!canRead) return;
    let alive = true;
    void Promise.all([context.invoke(list, {}, context.signal), context.invoke(read, {}, context.signal)]).then(
      ([rawProfiles, policy]) => {
        if (!alive) return;
        const next = Array.isArray(rawProfiles) ? (rawProfiles as Profile[]) : [];
        const p = policy as { profileId?: string; model?: string; thoughtLevel?: string };
        setProfiles(next);
        setProfileId(p.profileId ?? next[0]?.id ?? "");
        setModel(p.model ?? "");
        setThought(p.thoughtLevel ?? "");
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [attempt, canRead, context]);
  return {
    profiles,
    profileId,
    setProfileId,
    model,
    setModel,
    thought,
    setThought,
    retry: () => {
      setAttempt((n) => n + 1);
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
          if (alive) setConfig({ model: [], thoughtLevel: [] });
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

function useAgentSettings(context: UiComponentContext) {
  const selection = useAgentSelection(context);
  const { profileId, model, thought } = selection;
  const choices = useProfileChoices(context, profileId);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    await context.invoke(write, { profileId, model, thoughtLevel: thought }, context.signal).catch(() => undefined);
    setSaving(false);
  };
  return { ...selection, ...choices, saving, save };
}
