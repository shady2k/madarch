import fs from "node:fs";
import path from "node:path";

export interface WorkspaceRecord {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly plugins: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly compositionVersion?: 1;
}

export interface CreateWorkspaceInput {
  readonly name: string;
  readonly id?: string;
  readonly template?: string;
  readonly plugins?: readonly string[];
}

export interface UpdatePluginsInput {
  readonly enable?: readonly string[];
  readonly disable?: readonly string[];
  readonly template?: string | null;
}

export interface WorkspaceStore {
  list(): readonly WorkspaceRecord[];
  get(id: string): WorkspaceRecord | undefined;
  lastWorkspaceId(): string | null;
  create(input: CreateWorkspaceInput): WorkspaceRecord;
  open(workspaceId: string): WorkspaceRecord;
  updatePlugins(workspaceId: string, update: PluginUpdate): WorkspaceRecord;
}

type PluginUpdate = UpdatePluginsInput | ((current: WorkspaceRecord) => UpdatePluginsInput);

interface DiskState {
  lastWorkspaceId: string | null;
  workspaces: WorkspaceRecord[];
}

const SLUG_RE = /[^a-z0-9-]+/g;

function slugify(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(SLUG_RE, "-")
      .replace(/^-+|-+$/g, "") || "workspace"
  );
}

function uniqueId(base: string, existing: readonly WorkspaceRecord[]): string {
  const ids = new Set(existing.map((w) => w.id));
  if (!ids.has(base)) return base;
  for (let i = 2; i < 10_000; i++) {
    const candidate = `${base}-${String(i)}`;
    if (!ids.has(candidate)) return candidate;
  }
  return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

function readState(file: string): DiskState {
  if (!fs.existsSync(file)) return { lastWorkspaceId: null, workspaces: [] };
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<DiskState>;
  const workspaces = Array.isArray(raw.workspaces) ? raw.workspaces : [];
  return { lastWorkspaceId: typeof raw.lastWorkspaceId === "string" ? raw.lastWorkspaceId : null, workspaces };
}

function writeState(file: string, state: DiskState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

function dedupe(items: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return Object.freeze(out);
}

const freezeRecord = (r: WorkspaceRecord): WorkspaceRecord =>
  Object.freeze({ ...r, plugins: Object.freeze([...r.plugins]) });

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
  const record = freezeRecord({
    id,
    name,
    ...(input.template?.trim() ? { template: input.template.trim() } : {}),
    plugins: dedupe(input.plugins ?? []),
    compositionVersion: 1,
    createdAt: stamp,
    updatedAt: stamp,
  });
  state.workspaces.push(record);
  state.lastWorkspaceId = record.id;
  writeState(file, state);
  return record;
}

function openRecord(file: string, workspaceId: string): WorkspaceRecord {
  const state = readState(file);
  const found = state.workspaces.find((w) => w.id === workspaceId);
  if (!found) throw new Error("Workspace not found");
  state.lastWorkspaceId = found.id;
  writeState(file, state);
  return freezeRecord(found);
}

function updateRecord(file: string, workspaceId: string, change: PluginUpdate, now: () => string): WorkspaceRecord {
  const state = readState(file);
  const idx = state.workspaces.findIndex((w) => w.id === workspaceId);
  const current = idx >= 0 ? state.workspaces[idx] : undefined;
  if (!current) throw new Error("Workspace not found");
  const update = typeof change === "function" ? change(freezeRecord(current)) : change;
  const { template, ...rest } = current;
  const nextTemplate = update.template === null ? undefined : (update.template ?? template);
  const updated = freezeRecord({
    ...rest,
    compositionVersion: 1,
    ...(nextTemplate ? { template: nextTemplate } : {}),
    plugins: mergePlugins(current.plugins, update),
    updatedAt: now(),
  });
  state.workspaces[idx] = updated;
  writeState(file, state);
  return updated;
}

function writeLocked<T>(file: string, write: () => T): T {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  // Exclusive creation makes a competing process fail before reading the state to update.
  fs.mkdirSync(lock);
  try {
    return write();
  } finally {
    fs.rmdirSync(lock);
  }
}

export function createWorkspaceStore(
  stateFile: string,
  now: () => string = () => new Date().toISOString(),
): WorkspaceStore {
  return {
    list: () => Object.freeze(readState(stateFile).workspaces.map(freezeRecord)),
    get: (id) => {
      const found = readState(stateFile).workspaces.find((w) => w.id === id);
      return found ? freezeRecord(found) : undefined;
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
  };
}
