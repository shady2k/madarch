import {
  parseIdPrefixes,
  parseNavigation,
  type IdPrefixMap,
  type RawWorkspaceRecord,
  type WorkspaceDiskState,
  type WorkspaceNavigation,
  type WorkspaceStateStore,
} from "@madarch/contract-workspace-state";
import { slugify, uniqueId } from "./file-state.ts";
import {
  normalizeTranslationLanguages,
  normalizeTranslationLanguagesLenient,
  readContentLanguage,
  readStrictContentLanguage,
  readStrictTimeZone,
  readTimeZone,
} from "./language.ts";

export interface WorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage: string;
  readonly translationLanguages: readonly string[];
  readonly timeZone: string;
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly navigation?: WorkspaceNavigation;
  readonly idPrefixes?: IdPrefixMap;
  readonly compositionVersion?: 1;
  readonly disabledPlugins?: readonly string[];
}

export interface CreateWorkspaceInput {
  readonly name: string;
  readonly id?: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly translationLanguages?: readonly string[];
  readonly timeZone?: string;
  readonly navigation?: WorkspaceNavigation;
  readonly idPrefixes?: IdPrefixMap;
  readonly plugins?: readonly string[];
}

export interface UpdatePluginsInput {
  readonly enable?: readonly string[];
  readonly disable?: readonly string[];
  readonly template?: string | null;
  readonly disabledPlugins?: readonly string[];
}

export interface UpdateSettingsInput {
  readonly contentLanguage?: string;
  readonly translationLanguages?: readonly string[];
  readonly timeZone?: string;
  readonly navigation?: WorkspaceNavigation;
  readonly idPrefixes?: IdPrefixMap;
}

export interface WorkspaceStore {
  list(): readonly WorkspaceRecord[];
  get(id: string): WorkspaceRecord | undefined;
  lastWorkspaceId(): string | null;
  create(input: CreateWorkspaceInput): WorkspaceRecord;
  createAsync(input: CreateWorkspaceInput, signal?: AbortSignal): Promise<WorkspaceRecord>;
  open(workspaceId: string): WorkspaceRecord;
  openAsync(workspaceId: string, signal?: AbortSignal): Promise<WorkspaceRecord>;
  updatePlugins(workspaceId: string, update: PluginUpdate): WorkspaceRecord;
  updatePluginsAsync(workspaceId: string, update: PluginUpdate, signal?: AbortSignal): Promise<WorkspaceRecord>;
  updateSettings(workspaceId: string, update: UpdateSettingsInput): WorkspaceRecord;
  updateSettingsAsync(workspaceId: string, update: UpdateSettingsInput, signal?: AbortSignal): Promise<WorkspaceRecord>;
}

type PluginUpdate = UpdatePluginsInput | ((current: WorkspaceRecord) => UpdatePluginsInput);
type Now = () => string;

function dedupe(items: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return Object.freeze(out);
}

function frozenOptOuts(ids: readonly string[] | undefined) {
  if (ids === undefined) return {};
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))
    throw new Error("Invalid workspace disabled plugins");
  return { disabledPlugins: Object.freeze([...ids]) };
}

function frozenIdPrefixes(idPrefixes: RawWorkspaceRecord["idPrefixes"]) {
  return idPrefixes === undefined ? {} : { idPrefixes: parseIdPrefixes(idPrefixes) };
}
export function freezeRecord(r: RawWorkspaceRecord, strict: boolean): WorkspaceRecord {
  if (!Array.isArray(r.plugins) || !r.plugins.every((p) => typeof p === "string")) {
    throw new Error("Invalid workspace plugins");
  }
  const contentLanguage = strict
    ? readStrictContentLanguage(r.contentLanguage)
    : readContentLanguage(r.contentLanguage);
  const rawLanguages = Array.isArray(r.translationLanguages)
    ? r.translationLanguages.filter((tag): tag is string => typeof tag === "string" && Boolean(tag.trim()))
    : [];
  const translationLanguages = strict
    ? normalizeTranslationLanguages(rawLanguages, contentLanguage)
    : normalizeTranslationLanguagesLenient(rawLanguages, contentLanguage);
  const timeZone = strict ? readStrictTimeZone(r.timeZone) : readTimeZone(r.timeZone);
  return Object.freeze({
    ...r,
    contentLanguage,
    translationLanguages,
    timeZone,
    plugins: Object.freeze([...r.plugins]),
    ...frozenOptOuts(r.disabledPlugins),
    ...(r.navigation !== undefined ? { navigation: parseNavigation(r.navigation) } : {}),
    ...frozenIdPrefixes(r.idPrefixes),
  });
}

function mergePlugins(current: readonly string[], update: UpdatePluginsInput): readonly string[] {
  const drop = new Set((update.disable ?? []).map((p) => p.trim()));
  return dedupe([...current.filter((p) => !drop.has(p)), ...(update.enable ?? [])]);
}

function createRecord(state: WorkspaceDiskState, input: CreateWorkspaceInput, now: Now): WorkspaceRecord {
  const { template, ...settings } = input;
  const name = input.name.trim();
  if (!name) throw new Error("Workspace name is required");
  const id = input.id?.trim() ? input.id.trim() : uniqueId(slugify(name), state.workspaces);
  if (state.workspaces.some((w) => w.id === id)) throw new Error("Workspace already exists");
  const stamp = now();
  const record = freezeRecord(
    {
      ...settings,
      id,
      name,
      ...(template?.trim() ? { template: template.trim() } : {}),
      plugins: dedupe(input.plugins ?? []),
      compositionVersion: 1,
      createdAt: stamp,
      updatedAt: stamp,
    },
    true,
  );
  state.workspaces.push(record);
  state.lastWorkspaceId = record.id;
  return record;
}

function openRecord(state: WorkspaceDiskState, workspaceId: string): WorkspaceRecord {
  const found = state.workspaces.find((w) => w.id === workspaceId);
  if (!found) throw new Error("Workspace not found");
  const record = freezeRecord(found, true);
  state.lastWorkspaceId = record.id;
  return record;
}

function updateRecord(state: WorkspaceDiskState, workspaceId: string, change: PluginUpdate, now: Now): WorkspaceRecord {
  const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
  const current = idx >= 0 ? state.workspaces[idx] : undefined;
  if (!current) throw new Error("Workspace not found");
  const update = typeof change === "function" ? change(freezeRecord(current, false)) : change;
  const { template, ...rest } = current;
  const nextTemplate = update.template === null ? undefined : (update.template ?? template);
  const nextRaw: RawWorkspaceRecord = {
    ...rest,
    contentLanguage: current.contentLanguage === undefined ? readContentLanguage(undefined) : current.contentLanguage,
    compositionVersion: 1,
    ...(nextTemplate ? { template: nextTemplate } : {}),
    plugins: mergePlugins(current.plugins, update),
    ...frozenOptOuts(update.disabledPlugins),
    updatedAt: now(),
  };
  state.workspaces[idx] = nextRaw;
  return freezeRecord(nextRaw, false);
}

function updateSettings(
  state: WorkspaceDiskState,
  workspaceId: string,
  update: UpdateSettingsInput,
  now: Now,
): WorkspaceRecord {
  const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
  const current = idx >= 0 ? state.workspaces[idx] : undefined;
  if (!current) throw new Error("Workspace not found");
  const updated = freezeRecord({ ...current, ...update, updatedAt: now() }, true);
  state.workspaces[idx] = updated;
  return updated;
}

type StorageSource = WorkspaceStateStore | (() => WorkspaceStateStore);

export function createWorkspaceStore(
  source: StorageSource,
  stateFile: string,
  now: Now = () => new Date().toISOString(),
): WorkspaceStore {
  const storage = () => (typeof source === "function" ? source() : source);
  const read = () => storage().read(stateFile);
  const transactAsync = <T>(change: (state: WorkspaceDiskState) => T, signal?: AbortSignal): Promise<T> => {
    const store = storage();
    return store.transactAsync
      ? store.transactAsync(stateFile, change, signal)
      : Promise.resolve().then(() => store.transact(stateFile, change));
  };
  return {
    list: () => Object.freeze(read().workspaces.map((w) => freezeRecord(w, false))),
    get: (id) => {
      const found = read().workspaces.find((w) => w.id === id);
      return found ? freezeRecord(found, false) : undefined;
    },
    lastWorkspaceId: () => {
      const state = read();
      return state.lastWorkspaceId && state.workspaces.some((w) => w.id === state.lastWorkspaceId)
        ? state.lastWorkspaceId
        : null;
    },
    create: (input) => storage().transact(stateFile, (state) => createRecord(state, input, now)),
    createAsync: (input, signal) => transactAsync((state) => createRecord(state, input, now), signal),
    open: (workspaceId) => storage().transact(stateFile, (state) => openRecord(state, workspaceId)),
    openAsync: (workspaceId, signal) => transactAsync((state) => openRecord(state, workspaceId), signal),
    updatePlugins: (workspaceId, update) =>
      storage().transact(stateFile, (state) => updateRecord(state, workspaceId, update, now)),
    updatePluginsAsync: (workspaceId, update, signal) =>
      transactAsync((state) => updateRecord(state, workspaceId, update, now), signal),
    updateSettings: (workspaceId, update) =>
      storage().transact(stateFile, (state) => updateSettings(state, workspaceId, update, now)),
    updateSettingsAsync: (workspaceId, update, signal) =>
      transactAsync((state) => updateSettings(state, workspaceId, update, now), signal),
  };
}
