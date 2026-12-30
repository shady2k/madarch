import { useState, type ReactElement } from "react";
import type {
  UiBadgeProps,
  UiBadgeVariant,
  UiButtonProps,
  UiChoiceMenuProps,
  UiComponentContext,
  UiDialogProps,
  UiFormFieldProps,
  UiInputProps,
  UiPageHeaderProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  isPresetSelectable,
  isSelectable,
  timeoutMilliseconds,
  validLimit,
  type Preset,
  type Profile,
  type SettingsState,
} from "./ai-agent-state.ts";

export function statusBadge(status: Profile["status"]): { variant: UiBadgeVariant; label: string } {
  if (status === "not_installed") return { variant: "neutral", label: t("ai-status-not-installed") };
  if (status === "unavailable") return { variant: "attention", label: t("ai-status-unavailable") };
  return { variant: "arch", label: t("ai-status-connected") };
}

type BtnArgs = {
  context: UiComponentContext;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: UiButtonProps["variant"];
};

function SmallBtn({ context, label, onClick, disabled, variant = "outline" }: BtnArgs) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button
      type="button"
      variant={variant}
      size="sm"
      {...(disabled !== undefined ? { disabled } : {})}
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

function ProviderRowInfo({ context, provider }: { context: UiComponentContext; provider: Profile }) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const badge = statusBadge(provider.status);
  const src = provider.source === "env" ? "ai-source-env" : "ai-source-auto";
  return (
    <div className="grid gap-1 min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{provider.label}</span>
        <Badge variant={badge.variant}>{badge.label}</Badge>
        <Badge variant="outline">{t(src)}</Badge>
      </div>
      <p className="text-small text-muted break-all">{provider.command ?? provider.id} · ACP</p>
    </div>
  );
}

function ProviderRow(p: {
  context: UiComponentContext;
  state: SettingsState;
  provider: Profile;
  onSelect: (id: string) => void;
}): ReactElement {
  const off = p.state.busy || p.state.refreshing;
  const check = () => {
    void p.state.checkProvider(p.provider.id);
  };
  const pick = () => {
    p.onSelect(p.provider.id);
  };
  return (
    <div
      data-testid={"ai-provider-" + p.provider.id}
      className="grid gap-2 border-b border-[var(--border-subtle)] py-3 sm:flex sm:items-center sm:justify-between"
    >
      <ProviderRowInfo context={p.context} provider={p.provider} />
      {isSelectable(p.provider) && (
        <div className="flex flex-wrap gap-2 shrink-0">
          <SmallBtn context={p.context} label={t("ai-check")} disabled={off} onClick={check} />
          <SmallBtn
            context={p.context}
            label={t("ai-providers-select")}
            variant="default"
            disabled={off}
            onClick={pick}
          />
        </div>
      )}
    </div>
  );
}

export function ProvidersTab(p: {
  readonly context: UiComponentContext;
  readonly state: SettingsState;
  readonly onSelect: (id: string) => void;
}): ReactElement {
  const Header = p.context.component<UiPageHeaderProps>("ui.page-header");
  const refresh = () => {
    void p.state.refreshProviders();
  };
  return (
    <div className="mt-4 grid gap-4" data-testid="ai-providers-tab">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <Header variant="section" title={t("ai-providers-title")} />
          <p className="text-small text-muted">{t("ai-providers-desc")}</p>
        </div>
        <SmallBtn
          context={p.context}
          label={t(p.state.refreshing ? "ai-providers-refreshing" : "ai-providers-refresh")}
          disabled={p.state.refreshing || p.state.busy}
          onClick={refresh}
        />
      </div>
      <div className="grid gap-2">
        {p.state.profiles.map((provider) => (
          <ProviderRow
            key={provider.id}
            context={p.context}
            state={p.state}
            provider={provider}
            onSelect={p.onSelect}
          />
        ))}
      </div>
    </div>
  );
}

function presetSummary(state: SettingsState, preset: Preset): string {
  const label = state.profiles.find((p) => p.id === preset.profileId)?.label ?? preset.profileId;
  const min = t("ai-preset-timeout-short", { min: Math.round(preset.timeoutMs / 60000) });
  const turns = preset.maxTurns !== undefined ? t("ai-preset-turns-short", { n: preset.maxTurns }) : t("ai-unlimited");
  return [label, preset.model, preset.thoughtLevel, min, turns].filter(Boolean).join(" · ");
}

function PresetRowBtns({
  context,
  state,
  preset,
  active,
  onEdit,
}: {
  context: UiComponentContext;
  state: SettingsState;
  preset: Preset;
  active: boolean;
  onEdit: (x: Preset) => void;
}) {
  const pick = () => {
    void state.selectPreset(preset);
  };
  const edit = () => {
    onEdit(preset);
  };
  const del = () => {
    void state.deletePreset(preset.id);
  };
  const selectable = isPresetSelectable(state.profiles, preset);
  return (
    <div className="flex flex-wrap gap-2 shrink-0">
      <SmallBtn
        context={context}
        label={t("ai-preset-select")}
        variant={active ? "outline" : "default"}
        disabled={state.busy || !selectable}
        onClick={pick}
      />
      <SmallBtn context={context} label={t("ai-preset-edit")} disabled={state.busy} onClick={edit} />
      <SmallBtn context={context} label={t("ai-preset-delete")} disabled={state.busy} onClick={del} />
    </div>
  );
}

function PresetRow(p: {
  context: UiComponentContext;
  state: SettingsState;
  preset: Preset;
  onEdit: (x: Preset) => void;
}): ReactElement {
  const Badge = p.context.component<UiBadgeProps>("ui.badge");
  const active = p.state.activePresetId === p.preset.id;
  return (
    <div
      data-testid={"ai-preset-" + p.preset.id}
      className="grid gap-2 border-b border-[var(--border-subtle)] py-3 sm:flex sm:items-center sm:justify-between"
    >
      <div className="grid gap-1 min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{p.preset.name}</span>
          {active && <Badge variant="arch">{t("ai-preset-active")}</Badge>}
        </div>
        <p className="text-small text-muted break-words">{presetSummary(p.state, p.preset)}</p>
      </div>
      <PresetRowBtns context={p.context} state={p.state} preset={p.preset} active={active} onEdit={p.onEdit} />
    </div>
  );
}

function PresetsList(p: {
  context: UiComponentContext;
  state: SettingsState;
  onEdit: (x: Preset) => void;
}): ReactElement {
  if (p.state.presets.length === 0) {
    return (
      <div className="border-t border-[var(--border-subtle)] pt-4">
        <p className="text-small text-muted">{t("ai-presets-empty")}</p>
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      {p.state.presets.map((preset) => (
        <PresetRow key={preset.id} context={p.context} state={p.state} preset={preset} onEdit={p.onEdit} />
      ))}
    </div>
  );
}

export function PresetsTab(p: { readonly context: UiComponentContext; readonly state: SettingsState }): ReactElement {
  const Header = p.context.component<UiPageHeaderProps>("ui.page-header");
  const [editing, setEditing] = useState<Preset | "new" | null>(null);
  const openNew = () => {
    setEditing("new");
  };
  const close = () => {
    setEditing(null);
  };
  return (
    <div className="mt-4 grid gap-4" data-testid="ai-presets-tab">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <Header variant="section" title={t("ai-presets-title")} />
          <p className="text-small text-muted max-w-xl">{t("ai-presets-desc")}</p>
        </div>
        <SmallBtn
          context={p.context}
          label={t("ai-preset-create")}
          variant="default"
          disabled={p.state.selectableProfiles.length === 0 || p.state.busy}
          onClick={openNew}
        />
      </div>
      <PresetsList context={p.context} state={p.state} onEdit={setEditing} />
      {editing !== null && (
        <PresetDialog
          context={p.context}
          state={p.state}
          preset={editing === "new" ? undefined : editing}
          onClose={close}
        />
      )}
    </div>
  );
}

type Draft = { name: string; profileId: string; model: string; thought: string; timeout: string; turns: string };
const draftFromPreset = (p: Preset): Draft => ({
  name: p.name,
  profileId: p.profileId,
  model: p.model ?? "",
  thought: p.thoughtLevel ?? "",
  timeout: String(p.timeoutMs / 60000),
  turns: p.maxTurns === undefined ? "" : String(p.maxTurns),
});
const initialDraft = (state: SettingsState, preset?: Preset): Draft =>
  preset
    ? draftFromPreset(preset)
    : {
        name: "",
        profileId: state.profileId || (state.selectableProfiles[0]?.id ?? ""),
        model: state.model,
        thought: state.thought,
        timeout: "15",
        turns: "",
      };
const isValidDraft = (busy: boolean, draft: Draft) =>
  !busy &&
  draft.name.trim().length > 0 &&
  draft.profileId.length > 0 &&
  validLimit(String(timeoutMilliseconds(draft.timeout))) &&
  (draft.turns === "" || validLimit(draft.turns));

function DraftInput(p: {
  context: UiComponentContext;
  label: string;
  value: string;
  type?: UiInputProps["type"];
  placeholder?: string;
  onChange: (v: string) => void;
}) {
  const Field = p.context.component<UiFormFieldProps>("ui.form-field");
  const Input = p.context.component<UiInputProps>("ui.input");
  const change = (e: { target: { value: string } }) => {
    p.onChange(e.target.value);
  };
  return (
    <Field label={p.label}>
      <Input
        value={p.value}
        onChange={change}
        {...(p.type ? { type: p.type } : {})}
        {...(p.placeholder ? { placeholder: p.placeholder } : {})}
      />
    </Field>
  );
}

function PresetLimitsFields({
  context,
  draft,
  set,
}: {
  context: UiComponentContext;
  draft: Draft;
  set: (k: keyof Draft) => (v: string) => void;
}) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <DraftInput context={context} label={t("ai-model")} value={draft.model} onChange={set("model")} />
        <DraftInput context={context} label={t("ai-thought-level")} value={draft.thought} onChange={set("thought")} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <DraftInput
          context={context}
          label={t("ai-timeout")}
          value={draft.timeout}
          type="number"
          onChange={set("timeout")}
        />
        <DraftInput context={context} label={t("ai-turns")} value={draft.turns} type="number" onChange={set("turns")} />
      </div>
    </>
  );
}

function PresetFormFields(p: {
  context: UiComponentContext;
  state: SettingsState;
  draft: Draft;
  setDraft: (next: Draft) => void;
}): ReactElement {
  const Field = p.context.component<UiFormFieldProps>("ui.form-field");
  const Choice = p.context.component<UiChoiceMenuProps>("ui.choice-menu");
  const set = (k: keyof Draft) => (v: string) => {
    p.setDraft({ ...p.draft, [k]: v });
  };
  const opts = p.state.selectableProfiles.map((x) => ({ value: x.id, label: x.label }));
  return (
    <>
      <DraftInput
        context={p.context}
        label={t("ai-preset-name")}
        value={p.draft.name}
        placeholder={t("ai-preset-name-placeholder")}
        onChange={set("name")}
      />
      <Field label={t("ai-profile")}>
        <Choice
          label={t("ai-profile")}
          value={p.draft.profileId}
          className="w-full"
          options={opts}
          onChange={set("profileId")}
        />
      </Field>
      <PresetLimitsFields context={p.context} draft={p.draft} set={set} />
    </>
  );
}

function buildSaveInput(draft: Draft, preset?: Preset) {
  return {
    ...(preset ? { id: preset.id } : {}),
    name: draft.name,
    profileId: draft.profileId,
    model: draft.model,
    thoughtLevel: draft.thought,
    timeoutMs: timeoutMilliseconds(draft.timeout),
    ...(draft.turns === "" ? {} : { maxTurns: Number(draft.turns) }),
  };
}

function PresetDialog(p: {
  context: UiComponentContext;
  state: SettingsState;
  preset: Preset | undefined;
  onClose: () => void;
}): ReactElement {
  const Dialog = p.context.component<UiDialogProps>("ui.dialog");
  const [draft, setDraft] = useState(() => initialDraft(p.state, p.preset));
  const submit = () => {
    void p.state.savePreset(buildSaveInput(draft, p.preset)).then((ok) => {
      if (ok) p.onClose();
    });
  };
  const onOpenChange = (open: boolean) => {
    if (!open) p.onClose();
  };
  return (
    <Dialog open title={t(p.preset ? "ai-preset-dialog-edit" : "ai-preset-dialog-create")} onOpenChange={onOpenChange}>
      <div className="grid gap-3 pt-2">
        <PresetFormFields context={p.context} state={p.state} draft={draft} setDraft={setDraft} />
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <SmallBtn context={p.context} label={t("cancel")} onClick={p.onClose} />
          <SmallBtn
            context={p.context}
            label={t("save")}
            variant="default"
            disabled={!isValidDraft(p.state.busy, draft)}
            onClick={submit}
          />
        </div>
      </div>
    </Dialog>
  );
}
