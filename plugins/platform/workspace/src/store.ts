import { readState, slugify, uniqueId, writeLocked, writeState, type RawWorkspaceRecord } from "./file-state.ts";
import {
  normalizeTranslationLanguages,
  normalizeTranslationLanguagesLenient,
  readContentLanguage,
  readStrictContentLanguage,
} from "./language.ts";

export interface WorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly contentLanguage: string;
  readonly translationLanguages: readonly string[];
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
  readonly contentLanguage?: string;
  readonly translationLanguages?: readonly string[];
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
  const rawLanguages = Array.isArray(r.translationLanguages)
    ? r.translationLanguages.filter((tag): tag is string => typeof tag === "string" && Boolean(tag.trim()))
    : [];
  const translationLanguages = strict
    ? normalizeTranslationLanguages(rawLanguages, contentLanguage)
    : normalizeTranslationLanguagesLenient(rawLanguages, contentLanguage);
  return Object.freeze({ ...r, contentLanguage, translationLanguages, plugins: Object.freeze([...r.plugins]) });
}

function mergePlugins(current: readonly string[], update: UpdatePluginsInput): readonly string[] {
  const drop = new Set((update.disable ?? []).map((p) => p.trim()));
  return dedupe([...current.filter((p) => !drop.has(p)), ...(update.enable ?? [])]);
}

function createRecord(file: string, input: CreateWorkspaceInput, now: () => string): WorkspaceRecord {
  const name = input.name.trim();
  if (!name) throw new Error("Workspace name is required");
  const state = readState(file);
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
  writeState(file, state);
  return record;
}

function openRecord(file: string, workspaceId: string): WorkspaceRecord {
  const state = readState(file);
  const found = state.workspaces.find((w) => w.id === workspaceId);
  if (!found) throw new Error("Workspace not found");
  const record = freezeRecord(found, true);
  state.lastWorkspaceId = record.id;
  writeState(file, state);
  return record;
}

function updateRecord(file: string, workspaceId: string, change: PluginUpdate, now: () => string): WorkspaceRecord {
  const state = readState(file);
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
  writeState(file, state);
  return freezeRecord(nextRaw, false);
}

function updateSettingsRecord(
  file: string,
  workspaceId: string,
  update: UpdateSettingsInput,
  now: () => string,
): WorkspaceRecord {
  const state = readState(file);
  const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
  const current = idx >= 0 ? state.workspaces[idx] : undefined;
  if (!current) throw new Error("Workspace not found");
  const updated = freezeRecord({ ...current, ...update, updatedAt: now() }, true);
  state.workspaces[idx] = updated;
  writeState(file, state);
  return updated;
}

export function createWorkspaceStore(
  stateFile: string,
  now: () => string = () => new Date().toISOString(),
): WorkspaceStore {
  return {
    list: () => Object.freeze(readState(stateFile).workspaces.map((w) => freezeRecord(w, false))),
    get: (id) => {
      const found = readState(stateFile).workspaces.find((w) => w.id === id);
      return found ? freezeRecord(found, false) : undefined;
    },
    lastWorkspaceId: () => {
      const state = readState(stateFile);
      return state.lastWorkspaceId && state.workspaces.some((w) => w.id === state.lastWorkspaceId)
        ? state.lastWorkspaceId
        : null;
    },
    create: (input) => writeLocked(stateFile, () => createRecord(stateFile, input, now)),
    open: (workspaceId) => writeLocked(stateFile, () => openRecord(stateFile, workspaceId)),
    updatePlugins: (workspaceId, update) =>
      writeLocked(stateFile, () => updateRecord(stateFile, workspaceId, update, now)),
    updateSettings: (workspaceId, update) =>
      writeLocked(stateFile, () => updateSettingsRecord(stateFile, workspaceId, update, now)),
  };
}
