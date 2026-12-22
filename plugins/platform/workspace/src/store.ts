import type { RawWorkspaceRecord, WorkspaceDiskState, WorkspaceStateStore } from "@madarch/contract-workspace-state";
import { slugify, uniqueId } from "./file-state.ts";
import { normalizeContentLanguage, readContentLanguage, readStrictContentLanguage } from "./language.ts";

export interface WorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage: string;
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionVersion?: 1;
}

export interface CreateWorkspaceInput {
  readonly name: string;
  readonly id?: string;
  readonly template?: string;
  readonly contentLanguage?: string;
  readonly plugins?: readonly string[];
}

export interface UpdatePluginsInput {
  readonly enable?: readonly string[];
  readonly disable?: readonly string[];
  readonly template?: string | null;
}

export interface UpdateSettingsInput {
  readonly contentLanguage: string;
}

export interface WorkspaceStore {
  list(): readonly WorkspaceRecord[];
  get(id: string): WorkspaceRecord | undefined;
  lastWorkspaceId(): string | null;
  create(input: CreateWorkspaceInput): WorkspaceRecord;
  open(workspaceId: string): WorkspaceRecord;
  updatePlugins(workspaceId: string, update: PluginUpdate): WorkspaceRecord;
  updateSettings(workspaceId: string, update: UpdateSettingsInput): WorkspaceRecord;
}

type PluginUpdate = UpdatePluginsInput | ((current: WorkspaceRecord) => UpdatePluginsInput);

function dedupe(items: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return Object.freeze(out);
}

function freezeRecord(r: RawWorkspaceRecord, strict: boolean): WorkspaceRecord {
  if (!Array.isArray(r.plugins) || !r.plugins.every((p) => typeof p === "string")) {
    throw new Error("Invalid workspace plugins");
  }
  const contentLanguage = strict
    ? readStrictContentLanguage(r.contentLanguage)
    : readContentLanguage(r.contentLanguage);
  return Object.freeze({ ...r, contentLanguage, plugins: Object.freeze([...r.plugins]) });
}

function mergePlugins(current: readonly string[], update: UpdatePluginsInput): readonly string[] {
  const drop = new Set((update.disable ?? []).map((p) => p.trim()));
  return dedupe([...current.filter((p) => !drop.has(p)), ...(update.enable ?? [])]);
}

function createRecord(state: WorkspaceDiskState, input: CreateWorkspaceInput, now: () => string): WorkspaceRecord {
  const name = input.name.trim();
  if (!name) throw new Error("Workspace name is required");
  const id = input.id?.trim() ? input.id.trim() : uniqueId(slugify(name), state.workspaces);
  if (state.workspaces.some((w) => w.id === id)) throw new Error("Workspace already exists");
  const stamp = now();
  const record = freezeRecord(
    {
      id,
      name,
      ...(input.template?.trim() ? { template: input.template.trim() } : {}),
      contentLanguage: readStrictContentLanguage(input.contentLanguage),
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

function updateRecord(
  state: WorkspaceDiskState,
  workspaceId: string,
  change: PluginUpdate,
  now: () => string,
): WorkspaceRecord {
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
    updatedAt: now(),
  };
  state.workspaces[idx] = nextRaw;
  return freezeRecord(nextRaw, false);
}

function updateSettingsRecord(
  state: WorkspaceDiskState,
  workspaceId: string,
  update: UpdateSettingsInput,
  now: () => string,
): WorkspaceRecord {
  const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
  const current = idx >= 0 ? state.workspaces[idx] : undefined;
  if (!current) throw new Error("Workspace not found");
  const updated = freezeRecord(
    { ...current, contentLanguage: normalizeContentLanguage(update.contentLanguage), updatedAt: now() },
    true,
  );
  state.workspaces[idx] = updated;
  return updated;
}

type StorageSource = WorkspaceStateStore | (() => WorkspaceStateStore);

export function createWorkspaceStore(
  source: StorageSource,
  stateFile: string,
  now: () => string = () => new Date().toISOString(),
): WorkspaceStore {
  const storage = () => (typeof source === "function" ? source() : source);
  return {
    list: () =>
      Object.freeze(
        storage()
          .read(stateFile)
          .workspaces.map((w) => freezeRecord(w, false)),
      ),
    get: (id) => {
      const found = storage()
        .read(stateFile)
        .workspaces.find((w) => w.id === id);
      return found ? freezeRecord(found, false) : undefined;
    },
    lastWorkspaceId: () => {
      const state = storage().read(stateFile);
      return state.lastWorkspaceId && state.workspaces.some((w) => w.id === state.lastWorkspaceId)
        ? state.lastWorkspaceId
        : null;
    },
    create: (input) => storage().transact(stateFile, (state) => createRecord(state, input, now)),
    open: (workspaceId) => storage().transact(stateFile, (state) => openRecord(state, workspaceId)),
    updatePlugins: (workspaceId, update) =>
      storage().transact(stateFile, (state) => updateRecord(state, workspaceId, update, now)),
    updateSettings: (workspaceId, update) =>
      storage().transact(stateFile, (state) => updateSettingsRecord(state, workspaceId, update, now)),
  };
}
