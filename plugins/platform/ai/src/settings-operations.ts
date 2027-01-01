import {
  input,
  policyInput,
  presetCreateInput,
  presetDeleteInput,
  presetUpdateInput,
  profileInput,
} from "./settings.operation-schemas.ts";
import type { AiPreset, AiProfile, AiProvider, AiStore } from "@madarch/contract-ai";
import type { OperationContext, OperationProvider, OperationSpec } from "@madarch/contract-operations";

export type Profile = {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly driverId: string;
  readonly status?: AiProfile["status"];
  readonly source?: AiProfile["source"];
};
const text = (value: string | undefined): string => (typeof value === "string" ? value.trim() : "");
const workspace = (ctx: OperationContext) => ctx.workspaceId;
type ListFn = (signal: AbortSignal, refresh?: boolean) => Promise<readonly Profile[]>;

async function resolveProfiles(
  providers: ReadonlyMap<string, AiProvider>,
  fallback: readonly Profile[],
  signal: AbortSignal,
  refresh = false,
): Promise<readonly Profile[]> {
  const collected: Profile[] = [];
  const seen = new Set<string>();
  for (const [driverId, provider] of providers) {
    if (!provider.listProfiles) continue;
    for (const item of await provider.listProfiles(signal, refresh)) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      collected.push({ ...item, driverId });
    }
  }
  for (const item of fallback) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    collected.push(item);
  }
  return collected;
}

const toPublicProfiles = (items: readonly Profile[]): readonly AiProfile[] =>
  items.map(({ id, label, command, status, source }) => ({
    id,
    label,
    command,
    ...(status ? { status } : {}),
    ...(source ? { source } : {}),
  }));

export function aiSettingsOperations(
  store: AiStore,
  providers: ReadonlyMap<string, AiProvider>,
  profiles: readonly Profile[],
): OperationProvider {
  const list: ListFn = (signal, refresh = false) => resolveProfiles(providers, profiles, signal, refresh);
  return {
    owner: "ai-settings",
    prefix: "ai",
    operations: [...policyOperations(store, list), ...profileOperations(providers, list), ...presetOperations(store)],
  };
}

const readOp = (
  name: string,
  description: string,
  en: string,
  ru: string,
  inputSchema: OperationSpec["inputSchema"],
  handler: OperationSpec["handler"],
): OperationSpec => ({
  name,
  description,
  locales: { en: { title: en }, ru: { title: ru } },
  permission: "workspace.read",
  scope: "workspace",
  mode: "read",
  inputSchema,
  handler,
});

const writeOp = (
  name: string,
  description: string,
  en: string,
  ru: string,
  inputSchema: OperationSpec["inputSchema"],
  handler: OperationSpec["handler"],
): OperationSpec => ({
  name,
  description,
  locales: { en: { title: en }, ru: { title: ru } },
  permission: "workspace.write",
  scope: "workspace",
  mode: "write",
  inputSchema,
  handler,
});

function policyOperations(store: AiStore, list: ListFn): OperationSpec[] {
  return [
    readOp(
      "ai.settings.profiles",
      "List ACP profiles",
      "List ACP profiles",
      "Список профилей ACP",
      input,
      async (_, c) => toPublicProfiles(await list(c.signal, false)),
    ),
    readOp(
      "ai.settings.profiles.refresh",
      "Refresh ACP profiles",
      "Refresh ACP profiles",
      "Обновить профили ACP",
      input,
      async (_, c) => toPublicProfiles(await list(c.signal, true)),
    ),
    readOp(
      "ai.settings.policy.get",
      "Read AI policy",
      "Read AI policy",
      "Политика ИИ",
      input,
      async (_, c) =>
        (await store.loadPolicy(workspace(c), c.signal)) ?? {
          workspaceId: workspace(c),
          enabled: false,
          timeoutMs: 900000,
          maxTurns: 100,
        },
    ),
    policyUpdate(store, list),
  ];
}

type PolicyBody = {
  profileId: string;
  presetId?: string | null;
  model?: string;
  thoughtLevel?: string;
  enabled: boolean;
  timeoutMs: number;
  maxTurns: number | null;
};

async function requireSelectableProfile(
  list: ListFn,
  id: string,
  signal: AbortSignal,
  requireAvailable = false,
): Promise<Profile> {
  const profile = (await list(signal, false)).find((entry) => entry.id === id);
  if (!profile || profile.status === "not_installed" || (requireAvailable && profile.status === "unavailable"))
    throw new Error("ACP profile unavailable");
  return profile;
}

async function commitPolicy(store: AiStore, list: ListFn, v: PolicyBody, c: OperationContext) {
  const applyingPreset = Boolean(v.presetId && text(v.presetId));
  const profile = await requireSelectableProfile(list, v.profileId, c.signal, applyingPreset);
  const {
    maxTurns: prevTurns,
    presetId: prevPreset,
    ...current
  } = (await store.loadPolicy(workspace(c), c.signal)) ?? {};
  void prevTurns;
  if (!store.savePolicy) throw new Error("AI storage is read-only");
  const nextPreset = v.presetId === undefined ? prevPreset : v.presetId ? text(v.presetId) : undefined;
  await store.savePolicy(
    {
      ...current,
      workspaceId: workspace(c),
      enabled: v.enabled,
      timeoutMs: v.timeoutMs,
      ...(v.maxTurns === null ? {} : { maxTurns: v.maxTurns }),
      ...(nextPreset ? { presetId: nextPreset } : {}),
      profileId: profile.id,
      driverId: profile.driverId,
      model: text(v.model),
      thoughtLevel: text(v.thoughtLevel),
    },
    c.signal,
  );
  return { outcome: "committed" };
}

function policyUpdate(store: AiStore, list: ListFn): OperationSpec {
  return writeOp(
    "ai.settings.policy.update",
    "Update AI policy",
    "Update AI policy",
    "Изменение политики ИИ",
    policyInput,
    (raw, c) => commitPolicy(store, list, raw as PolicyBody, c),
  );
}

function profileOperations(providers: ReadonlyMap<string, AiProvider>, list: ListFn): OperationSpec[] {
  const discover: OperationSpec["handler"] = async (raw, ctx) => {
    const id = text((raw as Pick<PolicyBody, "profileId">).profileId);
    const profile = (await list(ctx.signal, false)).find((p) => p.id === id);
    const provider = profile && providers.get(profile.driverId);
    if (!profile || profile.status === "not_installed" || !provider?.getConfigOptions)
      throw new Error("ACP profile unavailable");
    return await provider.getConfigOptions(profile.id, ctx.signal);
  };
  return [
    readOp(
      "ai.settings.config-options",
      "Read ACP config options",
      "Read ACP config options",
      "Параметры конфигурации ACP",
      profileInput,
      discover,
    ),
    readOp(
      "ai.settings.check-connection",
      "Check ACP connection",
      "Check ACP connection",
      "Проверка подключения ACP",
      profileInput,
      async (raw, ctx) => {
        await discover(raw, ctx);
        return true;
      },
    ),
  ];
}

// The operation dispatcher validates these inputs against the registered schemas.
type PresetBody = Pick<PolicyBody, "profileId" | "model" | "thoughtLevel" | "timeoutMs" | "maxTurns"> & {
  name: string;
};
type PresetId = { id: string };

function buildPreset(id: string, ws: string, raw: PresetBody): AiPreset {
  const model = text(raw.model);
  const thoughtLevel = text(raw.thoughtLevel);
  const maxTurns = typeof raw.maxTurns === "number" ? raw.maxTurns : undefined;
  return {
    id,
    workspaceId: ws,
    name: text(raw.name),
    profileId: text(raw.profileId),
    timeoutMs: raw.timeoutMs,
    ...(model ? { model } : {}),
    ...(thoughtLevel ? { thoughtLevel } : {}),
    ...(maxTurns !== undefined ? { maxTurns } : {}),
  };
}

function savePreset(store: AiStore, id: string, raw: PresetBody, c: OperationContext) {
  if (!store.savePreset) return Promise.reject(new Error("AI storage is read-only"));
  const preset = buildPreset(id, workspace(c), raw);
  return store.savePreset(preset, c.signal).then(() => preset);
}

function deletePreset(store: AiStore, id: string, c: OperationContext) {
  if (!store.deletePreset) return Promise.reject(new Error("AI storage is read-only"));
  return store.deletePreset(workspace(c), text(id), c.signal).then(() => ({ outcome: "committed" }));
}

function presetOperations(store: AiStore): OperationSpec[] {
  return [
    readOp(
      "ai.settings.presets.list",
      "List AI presets",
      "List AI presets",
      "Список пресетов ИИ",
      input,
      async (_, c) => (store.listPresets ? await store.listPresets(workspace(c), c.signal) : []),
    ),
    writeOp(
      "ai.settings.presets.create",
      "Create AI preset",
      "Create AI preset",
      "Создать пресет ИИ",
      presetCreateInput,
      (r, c) => savePreset(store, crypto.randomUUID(), r as PresetBody, c),
    ),
    writeOp(
      "ai.settings.presets.update",
      "Update AI preset",
      "Update AI preset",
      "Изменить пресет ИИ",
      presetUpdateInput,
      (raw, c) => {
        const preset = raw as PresetBody & PresetId;
        return savePreset(store, text(preset.id), preset, c);
      },
    ),
    writeOp(
      "ai.settings.presets.delete",
      "Delete AI preset",
      "Delete AI preset",
      "Удалить пресет ИИ",
      presetDeleteInput,
      (r, c) => deletePreset(store, (r as PresetId).id, c),
    ),
  ];
}
