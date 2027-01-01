import { useCallback, useEffect, useState } from "react";
import { showToast, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type ProviderStatus = "connected" | "not_installed" | "unavailable";
export type ProfileSource = "env" | "auto";
export type Profile = { id: string; label: string; command?: string; status?: ProviderStatus; source?: ProfileSource };
export type Preset = {
  id: string;
  name: string;
  profileId: string;
  model?: string;
  thoughtLevel?: string;
  timeoutMs: number;
  maxTurns?: number;
};
export type Options = {
  model: readonly { value: string; label?: string }[];
  thoughtLevel: readonly { value: string; label?: string }[];
};
export type Policy = {
  profileId?: string;
  presetId?: string;
  model?: string;
  thoughtLevel?: string;
  timeoutMs?: number;
  maxTurns?: number;
  enabled?: boolean;
};

export const OPS = {
  list: "ai.settings.profiles",
  refresh: "ai.settings.profiles.refresh",
  options: "ai.settings.config-options",
  check: "ai.settings.check-connection",
  read: "ai.settings.policy.get",
  write: "ai.settings.policy.update",
  presetsList: "ai.settings.presets.list",
  presetsCreate: "ai.settings.presets.create",
  presetsUpdate: "ai.settings.presets.update",
  presetsDelete: "ai.settings.presets.delete",
} as const;

export const validLimit = (value: string) =>
  Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 2147483647;
export const timeoutMilliseconds = (minutes: string) => Math.round(Number(minutes) * 60000);
export const selectedValue = (choices: Options["model"] = [], selected: string) =>
  (choices.find(({ value }) => value === selected) ?? choices[0])?.value ?? "";
export const isSelectable = (p: Profile) => p.status !== "not_installed";
export const isPresetSelectable = (profiles: readonly Profile[], preset: Preset) =>
  profiles.some((p) => p.id === preset.profileId && isSelectable(p) && p.status !== "unavailable");
const hasOp = (context: UiComponentContext, name: string) => context.operations.some((o) => o.name === name);

function usePolicyFields() {
  const [timeout, setTimeoutValue] = useState("15");
  const [turns, setTurns] = useState("100");
  const [enabled, setEnabled] = useState(false);
  const [presetId, setPresetId] = useState("");
  return { timeout, setTimeoutValue, turns, setTurns, enabled, setEnabled, presetId, setPresetId };
}

function resolveInitialPreset(p: Policy, presets: Preset[]) {
  return p.presetId && presets.some((item) => item.id === p.presetId) ? p.presetId : "";
}

function useInitialData(
  context: UiComponentContext,
  apply: (profiles: Profile[], policy: Policy, presets: Preset[]) => void,
) {
  const [attempt, setAttempt] = useState(0);
  const [initial, setInitial] = useState<"loading" | "ready" | "error">("loading");
  const canRead = hasOp(context, OPS.list) && hasOp(context, OPS.read);
  const canPresets = hasOp(context, OPS.presetsList);
  useEffect(() => {
    if (!canRead) return;
    setInitial("loading");
    let alive = true;
    const presetReq = canPresets
      ? context.invoke(OPS.presetsList, {}, context.signal).catch(() => [])
      : Promise.resolve([]);
    void Promise.all([
      context.invoke(OPS.list, {}, context.signal),
      context.invoke(OPS.read, {}, context.signal),
      presetReq,
    ]).then(
      ([profiles, policy, presets]) => {
        if (!alive) return;
        apply(profiles as Profile[], policy as Policy, presets as Preset[]);
        setInitial("ready");
      },
      () => {
        if (alive) setInitial("error");
      },
    );
    return () => {
      alive = false;
    };
  }, [attempt, canRead, canPresets, context, apply]);
  return {
    initial: canRead ? initial : "ready",
    retry: () => {
      setAttempt((n) => n + 1);
    },
  };
}

function updateProfileStatus(
  setProfiles: React.Dispatch<React.SetStateAction<readonly Profile[]>>,
  profileId: string,
  status: ProviderStatus,
) {
  setProfiles((prev) =>
    prev.some((p) => p.id === profileId && p.status !== status)
      ? prev.map((p) => (p.id === profileId ? { ...p, status } : p))
      : prev,
  );
}

function useProfileChoices(
  context: UiComponentContext,
  profileId: string,
  setProfiles: React.Dispatch<React.SetStateAction<readonly Profile[]>>,
) {
  const [config, setConfig] = useState<Options>();
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!profileId || !hasOp(context, OPS.options)) {
      setConfig(undefined);
      setLoading(false);
      return;
    }
    let alive = true;
    setConfig(undefined);
    setLoading(true);
    void context
      .invoke(OPS.options, { profileId }, context.signal)
      .then(
        (value) => {
          if (!alive) return;
          setConfig(value as Options);
          updateProfileStatus(setProfiles, profileId, "connected");
        },
        () => {
          if (!alive) return;
          setConfig(undefined);
          updateProfileStatus(setProfiles, profileId, "unavailable");
        },
      )
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [context, profileId, setProfiles]);
  return { config, loading };
}

type PolicyDraft = {
  enabled: boolean;
  profileId: string;
  presetId: string;
  timeout: string;
  turns: string;
  model: string;
  thought: string;
};
const presetPolicy = (enabled: boolean, preset: Preset) => ({
  profileId: preset.profileId,
  presetId: preset.id,
  enabled,
  timeoutMs: preset.timeoutMs,
  maxTurns: preset.maxTurns ?? null,
  model: preset.model ?? "",
  thoughtLevel: preset.thoughtLevel ?? "",
});
function buildPolicyPayload(state: PolicyDraft, config: Options | undefined, preset?: Preset) {
  if (preset) return presetPolicy(state.enabled, preset);
  return {
    profileId: state.profileId,
    presetId: state.presetId || null,
    enabled: state.enabled,
    timeoutMs: timeoutMilliseconds(state.timeout),
    maxTurns: state.turns === "" ? null : Number(state.turns),
    model: selectedValue(config?.model, state.model),
    thoughtLevel: selectedValue(config?.thoughtLevel, state.thought),
  };
}

function buildPresetPayload(draft: Omit<Preset, "id"> & { id?: string }) {
  return {
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name.trim(),
    profileId: draft.profileId,
    model: draft.model?.trim() ?? "",
    thoughtLevel: draft.thoughtLevel?.trim() ?? "",
    timeoutMs: draft.timeoutMs,
    maxTurns: draft.maxTurns ?? null,
  };
}

async function runPresetSave(
  context: UiComponentContext,
  draft: Omit<Preset, "id"> & { id?: string },
  setBusy: (v: boolean) => void,
  setPresets: React.Dispatch<React.SetStateAction<readonly Preset[]>>,
): Promise<boolean> {
  setBusy(true);
  const isEdit = Boolean(draft.id);
  try {
    const saved = (await context.invoke(
      isEdit ? OPS.presetsUpdate : OPS.presetsCreate,
      buildPresetPayload(draft),
      context.signal,
    )) as Preset;
    setPresets((prev) => (isEdit ? prev.map((p) => (p.id === saved.id ? saved : p)) : [...prev, saved]));
    showToast({ variant: "status", message: t("ai-preset-saved") });
    return true;
  } catch {
    showToast({ variant: "alert", message: t("ai-preset-save-error") });
    return false;
  } finally {
    setBusy(false);
  }
}

async function runCheck(
  context: UiComponentContext,
  targetId: string,
  setBusy: (v: boolean) => void,
  setProfiles: React.Dispatch<React.SetStateAction<readonly Profile[]>>,
) {
  setBusy(true);
  try {
    await context.invoke(OPS.check, { profileId: targetId }, context.signal);
    setProfiles((prev) => prev.map((p) => (p.id === targetId ? { ...p, status: "connected" } : p)));
    showToast({ variant: "status", message: t("ai-check-ok") });
  } catch {
    setProfiles((prev) => prev.map((p) => (p.id === targetId ? { ...p, status: "unavailable" } : p)));
    showToast({ variant: "alert", message: t("ai-check-error") });
  } finally {
    setBusy(false);
  }
}

async function runRefresh(
  context: UiComponentContext,
  profileId: string,
  setRefreshing: (v: boolean) => void,
  setProfiles: React.Dispatch<React.SetStateAction<readonly Profile[]>>,
  setProfileId: (id: string) => void,
  fallback: () => void,
) {
  if (!hasOp(context, OPS.refresh)) {
    fallback();
    return;
  }
  setRefreshing(true);
  try {
    const next = (await context.invoke(OPS.refresh, {}, context.signal)) as Profile[];
    setProfiles(next);
    const selectable = next.filter(isSelectable);
    if (!selectable.some((p) => p.id === profileId)) setProfileId(selectable[0]?.id ?? "");
    showToast({ variant: "status", message: t("ai-providers-refreshed") });
  } catch {
    showToast({ variant: "alert", message: t("ai-providers-refresh-error") });
  } finally {
    setRefreshing(false);
  }
}

function useCoreSelection() {
  const [profiles, setProfiles] = useState<readonly Profile[]>([]);
  const [presets, setPresets] = useState<readonly Preset[]>([]);
  const [profileId, setProfileId] = useState("");
  const [model, setModel] = useState("");
  const [thought, setThought] = useState("");
  const [activePresetId, setActivePresetId] = useState("");
  return {
    profiles,
    setProfiles,
    presets,
    setPresets,
    profileId,
    setProfileId,
    model,
    setModel,
    thought,
    setThought,
    activePresetId,
    setActivePresetId,
  };
}

function useSelectionState(context: UiComponentContext) {
  const fields = usePolicyFields();
  const core = useCoreSelection();
  const { setTimeoutValue, setTurns, setEnabled, setPresetId } = fields;
  const apply = useCallback(
    (next: Profile[], p: Policy, nextPresets: Preset[]) => {
      const selectable = next.filter(isSelectable);
      core.setProfiles(next);
      core.setPresets(nextPresets);
      core.setModel(p.model ?? "");
      core.setThought(p.thoughtLevel ?? "");
      core.setProfileId((selectable.find(({ id }) => id === p.profileId) ?? selectable[0])?.id ?? "");
      setTimeoutValue(String((p.timeoutMs ?? 900000) / 60000));
      setTurns(p.maxTurns === undefined ? "" : String(p.maxTurns));
      setEnabled(p.enabled === true);
      const pid = resolveInitialPreset(p, nextPresets);
      setPresetId(pid);
      core.setActivePresetId(pid);
    },
    [
      setTimeoutValue,
      setTurns,
      setEnabled,
      setPresetId,
      core.setProfiles,
      core.setPresets,
      core.setModel,
      core.setThought,
      core.setProfileId,
      core.setActivePresetId,
    ],
  );
  const initial = useInitialData(context, apply);
  return { ...fields, ...core, ...initial };
}

function applyPreset(sel: ReturnType<typeof useSelectionState>, preset: Preset | undefined) {
  if (!preset) {
    sel.setPresetId("");
    return;
  }
  if (!isPresetSelectable(sel.profiles, preset)) return;
  sel.setPresetId(preset.id);
  sel.setProfileId(preset.profileId);
  sel.setModel(preset.model ?? "");
  sel.setThought(preset.thoughtLevel ?? "");
  sel.setTimeoutValue(String(preset.timeoutMs / 60000));
  sel.setTurns(preset.maxTurns === undefined ? "" : String(preset.maxTurns));
}

async function runPolicySave(
  context: UiComponentContext,
  sel: ReturnType<typeof useSelectionState>,
  config: Options | undefined,
  setBusy: (v: boolean) => void,
  preset?: Preset,
) {
  if (preset && !isPresetSelectable(sel.profiles, preset)) {
    showToast({ variant: "alert", message: t("ai-preset-apply-error") });
    return;
  }
  setBusy(true);
  try {
    await context.invoke(OPS.write, buildPolicyPayload(sel, config, preset), context.signal);
    if (preset) applyPreset(sel, preset);
    sel.setActivePresetId(preset ? preset.id : sel.presetId);
    showToast({ variant: "status", message: t(preset ? "ai-preset-applied" : "ai-save-ok") });
  } catch {
    showToast({ variant: "alert", message: t(preset ? "ai-preset-apply-error" : "ai-save-error") });
  } finally {
    setBusy(false);
  }
}

async function runPresetDelete(
  context: UiComponentContext,
  sel: ReturnType<typeof useSelectionState>,
  setBusy: (v: boolean) => void,
  id: string,
) {
  setBusy(true);
  try {
    await context.invoke(OPS.presetsDelete, { id }, context.signal);
    sel.setPresets((prev) => prev.filter((p) => p.id !== id));
    if (sel.presetId === id) sel.setPresetId("");
    if (sel.activePresetId === id) sel.setActivePresetId("");
    showToast({ variant: "status", message: t("ai-preset-deleted") });
  } catch {
    showToast({ variant: "alert", message: t("ai-preset-delete-error") });
  } finally {
    setBusy(false);
  }
}

export function useAgentSettings(context: UiComponentContext) {
  const sel = useSelectionState(context);
  const choices = useProfileChoices(context, sel.profileId, sel.setProfiles);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  return {
    ...sel,
    ...choices,
    selectableProfiles: sel.profiles.filter(isSelectable),
    busy,
    refreshing,
    setProfileId: (id: string) => {
      sel.setProfileId(id);
      sel.setModel("");
      sel.setThought("");
      sel.setPresetId("");
    },
    applyPresetFields: (preset: Preset | undefined) => {
      applyPreset(sel, preset);
    },
    check: () => runCheck(context, sel.profileId, setBusy, sel.setProfiles),
    checkProvider: (id: string) => runCheck(context, id, setBusy, sel.setProfiles),
    refreshProviders: () =>
      runRefresh(context, sel.profileId, setRefreshing, sel.setProfiles, sel.setProfileId, sel.retry),
    save: () => runPolicySave(context, sel, choices.config, setBusy),
    selectPreset: (preset: Preset) => runPolicySave(context, sel, choices.config, setBusy, preset),
    savePreset: (draft: Omit<Preset, "id"> & { id?: string }) => runPresetSave(context, draft, setBusy, sel.setPresets),
    deletePreset: (id: string) => runPresetDelete(context, sel, setBusy, id),
  };
}

export type SettingsState = ReturnType<typeof useAgentSettings>;
