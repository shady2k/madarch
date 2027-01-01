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

export interface RemoveWorkspaceResult {
  readonly deleted: WorkspaceRecord;
  readonly previousLastId: string | null;
  readonly next: WorkspaceRecord | null;
  readonly workspaces: readonly WorkspaceRecord[];
}

export interface WorkspaceStore {
  list(): readonly WorkspaceRecord[];
  get(id: string): WorkspaceRecord | undefined;
  lastWorkspaceId(): string | null;
  create(input: CreateWorkspaceInput): WorkspaceRecord;
  createAsync(input: CreateWorkspaceInput, signal?: AbortSignal): Promise<WorkspaceRecord>;
  open(workspaceId: string): WorkspaceRecord;
  openAsync(workspaceId: string, signal?: AbortSignal): Promise<WorkspaceRecord>;
  rename(workspaceId: string, name: string): WorkspaceRecord;
  renameAsync(workspaceId: string, name: string, signal?: AbortSignal): Promise<WorkspaceRecord>;
  remove(workspaceId: string): RemoveWorkspaceResult;
  removeAsync(workspaceId: string, signal?: AbortSignal): Promise<RemoveWorkspaceResult>;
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
  return { disabledPlugins: dedupe(ids) };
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
    plugins: dedupe(r.plugins),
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

function renameRecord(state: WorkspaceDiskState, workspaceId: string, rawName: string, now: Now): WorkspaceRecord {
  const name = rawName.trim();
  if (!name) throw new Error("Workspace name is required");
  const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
  const current = idx >= 0 ? state.workspaces[idx] : undefined;
  if (!current) throw new Error("Workspace not found");
  const updated = freezeRecord({ ...current, name, updatedAt: now() }, false);
  state.workspaces[idx] = updated;
  return updated;
}

function omitSource(sources: WorkspaceDiskState["sources"], workspaceId: string): WorkspaceDiskState["sources"] {
  if (!sources || !Object.hasOwn(sources, workspaceId)) return sources;
  return Object.fromEntries(Object.entries(sources).filter(([key]) => key !== workspaceId));
}

function pickNextWorkspace(workspaces: readonly RawWorkspaceRecord[], previousLastId: string | null) {
  if (previousLastId) {
    const keep = workspaces.find((w) => w.id === previousLastId);
    if (keep) return keep;
  }
  return workspaces[0] ?? null;
}

function applySourceRemoval(state: WorkspaceDiskState, workspaceId: string): void {
  const nextSources = omitSource(state.sources, workspaceId);
  if (nextSources && nextSources !== state.sources) state.sources = nextSources;
}

function removeRecord(
  state: WorkspaceDiskState,
  workspaceId: string,
  migrate?: WorkspaceMigration,
): RemoveWorkspaceResult {
  const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
  const current = state.workspaces[idx];
  if (!current) throw new Error("Workspace not found");
  const previousLastId = state.lastWorkspaceId;
  state.workspaces.splice(idx, 1);
  applySourceRemoval(state, workspaceId);
  const nextRaw = pickNextWorkspace(state.workspaces, previousLastId === workspaceId ? null : previousLastId);
  state.lastWorkspaceId = nextRaw?.id ?? null;
  const read = (record: RawWorkspaceRecord) => freezeRecord(migrate?.(record) ?? record, false);
  return {
    deleted: read(current),
    previousLastId,
    next: nextRaw ? read(nextRaw) : null,
    workspaces: Object.freeze(state.workspaces.map(read)),
  };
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

export type WorkspaceMigration = (record: RawWorkspaceRecord) => RawWorkspaceRecord;

type StorageSource = WorkspaceStateStore | (() => WorkspaceStateStore);

function stateAccess(source: StorageSource, stateFile: string, migrate?: WorkspaceMigration) {
  const storage = () => (typeof source === "function" ? source() : source);
  const read = () => {
    const state = storage().read(stateFile);
    return migrate ? { ...state, workspaces: state.workspaces.map(migrate) } : state;
  };
  const changeFor =
    <T>(id: string, change: (state: WorkspaceDiskState) => T) =>
    (state: WorkspaceDiskState) => {
      if (migrate) {
        const index = state.workspaces.findIndex((record) => record.id === id);
        const record = state.workspaces[index];
        if (record) state.workspaces[index] = migrate(record);
      }
      return change(state);
    };
  const tx = <T>(change: (state: WorkspaceDiskState) => T) => storage().transact(stateFile, change);
  const txAsync = <T>(change: (state: WorkspaceDiskState) => T, signal?: AbortSignal): Promise<T> => {
    const store = storage();
    return store.transactAsync
      ? store.transactAsync(stateFile, change, signal)
      : Promise.resolve().then(() => store.transact(stateFile, change));
  };
  return { read, changeFor, tx, txAsync };
}

function workspaceReads(read: () => WorkspaceDiskState) {
  return {
    list: () => Object.freeze(read().workspaces.map((w) => freezeRecord(w, false))),
    get: (id: string) => {
      const found = read().workspaces.find((w) => w.id === id);
      return found ? freezeRecord(found, false) : undefined;
    },
    lastWorkspaceId: () => {
      const s = read();
      return s.lastWorkspaceId && s.workspaces.some((w) => w.id === s.lastWorkspaceId) ? s.lastWorkspaceId : null;
    },
  };
}

export function createWorkspaceStore(
  source: StorageSource,
  stateFile: string,
  now: Now = () => new Date().toISOString(),
  migrate?: WorkspaceMigration,
): WorkspaceStore {
  const { read, changeFor, tx, txAsync } = stateAccess(source, stateFile, migrate);
  const open = (id: string) => changeFor(id, (state) => openRecord(state, id));
  const rename = (id: string, name: string) => changeFor(id, (state) => renameRecord(state, id, name, now));
  const plugins = (id: string, update: PluginUpdate) => changeFor(id, (state) => updateRecord(state, id, update, now));
  const settings = (id: string, update: UpdateSettingsInput) =>
    changeFor(id, (state) => updateSettings(state, id, update, now));
  return {
    ...workspaceReads(read),
    create: (input) => tx((state) => createRecord(state, input, now)),
    createAsync: (input, signal) => txAsync((state) => createRecord(state, input, now), signal),
    open: (id) => tx(open(id)),
    openAsync: (id, signal) => txAsync(open(id), signal),
    rename: (id, name) => tx(rename(id, name)),
    renameAsync: (id, name, signal) => txAsync(rename(id, name), signal),
    remove: (id) => tx((state) => removeRecord(state, id, migrate)),
    removeAsync: (id, signal) => txAsync((state) => removeRecord(state, id, migrate), signal),
    updatePlugins: (id, update) => tx(plugins(id, update)),
    updatePluginsAsync: (id, update, signal) => txAsync(plugins(id, update), signal),
    updateSettings: (id, update) => tx(settings(id, update)),
    updateSettingsAsync: (id, update, signal) => txAsync(settings(id, update), signal),
  };
}
