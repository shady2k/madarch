import { useState, type ReactElement } from "react";
import type {
  UiAlertProps,
  UiBadgeProps,
  UiButtonProps,
  UiChoiceMenuProps,
  UiComponentContext,
  UiFieldLabelProps,
  UiFormFieldProps,
  UiInputProps,
  UiPageHeaderProps,
  UiPageLoadingProps,
  UiTabsProps,
} from "@madarch/contract-ui";
import { SECTION_CLS } from "./layout.ts";
import { t } from "./messages.ts";
import {
  isPresetSelectable,
  timeoutMilliseconds,
  useAgentSettings,
  validLimit,
  type SettingsState,
} from "./ai-agent-state.ts";
import { PresetsTab, ProvidersTab, statusBadge } from "./ai-agent-tabs.tsx";

type AgentTabId = "general" | "providers" | "presets";

function renderTabBody(
  tab: AgentTabId,
  context: UiComponentContext,
  state: SettingsState,
  setTab: (id: AgentTabId) => void,
) {
  if (tab === "providers") {
    return (
      <ProvidersTab
        context={context}
        state={state}
        onSelect={(id) => {
          state.setProfileId(id);
          setTab("general");
        }}
      />
    );
  }
  if (tab === "presets") return <PresetsTab context={context} state={state} />;
  if (state.initial === "error" || state.selectableProfiles.length === 0) {
    return (
      <AgentUnavailable
        context={context}
        state={state}
        onOpenProviders={() => {
          setTab("providers");
        }}
      />
    );
  }
  return <GeneralTab context={context} state={state} />;
}

export function AiAgentSection({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  const Tabs = context.component<UiTabsProps>("ui.tabs");
  const state = useAgentSettings(context);
  const [tab, setTab] = useState<AgentTabId>("general");
  if (state.initial === "loading") return <PageLoading label={t("ai-loading-settings")} variant="strip" />;
  const activeProfile = state.profiles.find((p) => p.id === state.profileId);
  const badge = activeProfile && state.config ? statusBadge(activeProfile.status) : undefined;
  const tabItems = [
    { id: "general", label: t("ai-tab-general"), active: tab === "general" },
    { id: "providers", label: t("ai-tab-providers"), active: tab === "providers" },
    { id: "presets", label: t("ai-tab-presets"), active: tab === "presets" },
  ];
  return (
    <section className={SECTION_CLS} data-testid="ai-agent-settings">
      <Header
        variant="section"
        title={t("ai-agent")}
        badgePosition="inline"
        badge={badge ? <Badge variant={badge.variant}>{badge.label}</Badge> : undefined}
      />
      <div className="mt-3">
        <Tabs
          items={tabItems}
          activeId={tab}
          label={t("ai-tabs-label")}
          compact
          onSelect={(id) => {
            setTab(id as AgentTabId);
          }}
        />
      </div>
      {renderTabBody(tab, context, state, setTab)}
    </section>
  );
}

function AgentUnavailable({
  context,
  state,
  onOpenProviders,
}: {
  context: UiComponentContext;
  state: SettingsState;
  onOpenProviders: () => void;
}): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Button = context.component<UiButtonProps>("ui.button");
  const failed = state.initial === "error";
  return (
    <div className="mt-4 grid justify-items-start gap-3 border-t border-[var(--border-subtle)] pt-4">
      <Header variant="section" title={t(failed ? "ai-load-error" : "ai-empty-title")} />
      {!failed && <p className="max-w-xl text-small text-muted">{t("ai-empty-instructions")}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={state.retry}>
          {t("ai-agent-retry")}
        </Button>
        {!failed && state.profiles.length > 0 && (
          <Button type="button" size="sm" onClick={onOpenProviders}>
            {t("ai-open-providers")}
          </Button>
        )}
      </div>
    </div>
  );
}

const mapOpts = (values: readonly { value: string; label?: string }[] = []) =>
  values.map((v) => ({ value: v.value, label: v.label ?? v.value }));

function ModelChoiceField(p: {
  context: UiComponentContext;
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Field = p.context.component<UiFormFieldProps>("ui.form-field");
  return (
    <Field label={p.label}>
      <Choice
        label={p.label}
        value={p.value}
        options={p.options}
        onChange={p.onChange}
        className="w-full"
        {...(p.disabled ? { disabledReason: "" } : {})}
      />
    </Field>
  );
}

function ModelChoiceGroup({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  const cmd = state.profiles.find(({ id }) => id === state.profileId)?.command ?? "";
  const profiles = state.selectableProfiles.map((x) => ({ value: x.id, label: x.label }));
  return (
    <div className="relative grid content-start gap-2 border-t pt-3">
      {state.loading ? <PageLoading label={t("loading")} variant="strip" /> : null}
      <Header variant="section" title={t("ai-agent-model-group")} />
      <div className="grid gap-3 min-[901px]:grid-cols-3">
        <ModelChoiceField
          context={context}
          label={t("ai-profile")}
          value={state.profileId}
          options={profiles}
          onChange={state.setProfileId}
        />
        <ModelChoiceField
          context={context}
          label={t("ai-model")}
          value={state.model}
          options={mapOpts(state.config?.model)}
          onChange={state.setModel}
          disabled={state.loading}
        />
        <ModelChoiceField
          context={context}
          label={t("ai-thought-level")}
          value={state.thought}
          options={mapOpts(state.config?.thoughtLevel)}
          onChange={state.setThought}
          disabled={state.loading}
        />
      </div>
      <p className="text-small text-muted">
        {t("ai-command")}: {cmd} · ACP
      </p>
    </div>
  );
}

function LimitsGroup({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const Input = context.component<UiInputProps>("ui.input");
  return (
    <div className="grid content-start gap-2 border-t pt-3">
      <Header variant="section" title={t("ai-session-limits")} />
      <div className="grid gap-3 lg:grid-cols-2">
        <Field layout="compact" label={t("ai-timeout")}>
          <Input
            type="number"
            value={state.timeout}
            onChange={(e) => {
              state.setTimeoutValue(e.target.value);
            }}
          />
        </Field>
        <Field layout="compact" label={t("ai-turns")}>
          <Input
            type="number"
            value={state.turns}
            onChange={(e) => {
              state.setTurns(e.target.value);
            }}
          />
        </Field>
      </div>
      <p className="text-small text-muted">{t("ai-limit-hint")}</p>
    </div>
  );
}

function PresetSelectGroup({
  context,
  state,
}: {
  context: UiComponentContext;
  state: SettingsState;
}): ReactElement | null {
  const Choice = context.component<UiChoiceMenuProps>("ui.choice-menu");
  const Field = context.component<UiFormFieldProps>("ui.form-field");
  const selectablePresets = state.presets.filter((p) => isPresetSelectable(state.profiles, p));
  if (selectablePresets.length === 0) return null;
  const options = [
    { value: "", label: t("ai-preset-none") },
    ...selectablePresets.map((p) => ({ value: p.id, label: p.name })),
  ];
  return (
    <div className="grid content-start gap-2 border-t pt-3">
      <Field label={t("ai-preset")}>
        <Choice
          label={t("ai-preset")}
          value={state.presetId}
          className="w-full"
          options={options}
          onChange={(value) => {
            state.applyPresetFields(state.presets.find((p) => p.id === value));
          }}
        />
      </Field>
    </div>
  );
}

const isSaveInvalid = (state: SettingsState) =>
  state.busy ||
  state.loading ||
  !state.config ||
  !validLimit(String(timeoutMilliseconds(state.timeout))) ||
  (state.turns !== "" && !validLimit(state.turns));

function GeneralActions({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const check = () => {
    void state.check();
  };
  const save = () => {
    void state.save();
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={state.busy || !state.profileId} onClick={check}>
        {t("ai-check")}
      </Button>
      <Button type="button" disabled={isSaveInvalid(state)} onClick={save}>
        {t("save")}
      </Button>
    </div>
  );
}

function GeneralTab({ context, state }: { context: UiComponentContext; state: SettingsState }): ReactElement {
  const Label = context.component<UiFieldLabelProps>("ui.field-label");
  const Input = context.component<UiInputProps>("ui.input");
  const Alert = context.component<UiAlertProps>("ui.alert");
  const toggle = (e: { target: { checked?: boolean } }) => {
    state.setEnabled(e.target.checked === true);
  };
  return (
    <div className="mt-4 grid gap-5" data-testid="ai-general-tab">
      <Label className="flex items-center justify-between gap-3">
        {t("ai-enabled")}
        <Input type="checkbox" role="switch" checked={state.enabled} onChange={toggle} />
      </Label>
      <PresetSelectGroup context={context} state={state} />
      <ModelChoiceGroup context={context} state={state} />
      <LimitsGroup context={context} state={state} />
      <GeneralActions context={context} state={state} />
      {!state.loading && !state.config && <Alert variant="problem">{t("ai-load-error")}</Alert>}
    </div>
  );
}
