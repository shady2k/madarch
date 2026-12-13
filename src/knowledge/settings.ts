/**
 * The user's settings on this machine (decision 0031): kept in the madarch home
 * (`settings.json`), not in a product and not in the browser, so the role a
 * person chose follows them to every product and survives a changed port.
 * Today the file holds the role the reader reads as; the first open asks once
 * (`asked`), and a skip means "everything".
 */
import { randomBytes } from 'node:crypto';
import { withExclusiveFileLock } from '../adapters/postgres-cluster.js';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withSpanSync } from '../obs/trace.js';
import { madarchHome, type DraftEnv } from '../product/home.js';
import { DEFAULT_RAW_DAYS } from '../obs/retention.js';
import { EVERY_ROLE } from '../product/manifest/kinds.js';

const SETTINGS_FILE = 'settings.json';

/**
 * The roles a reader can choose for one product: the roles its manifest declares, in its order, with "everything"
 * last — it is every role at once. A product with no roles declared offers "everything" alone.
 */
export function choosableRoles(declared: Iterable<string>): string[] {
  return [...declared, EVERY_ROLE];
}

export interface Settings {
  /** The role chosen; "everything" until one is chosen. */
  role: string;
  /** Whether the reader was asked (and chose or skipped). */
  asked: boolean;
  /** Whether this machine and its person chose to run plugins without isolation; absent when nobody was asked. */
  pluginsUnconfined?: boolean;
}

export const settingsPath = (env: DraftEnv): string => join(madarchHome(env), SETTINGS_FILE);

/**
 * What this machine keeps of the raw telemetry — the spans, the logs and the agent journal (decision 0039, item
 * 33): `traceRetentionDays` (three days when it is left out, «Пусть у нас очень подробные логи там хранятся 3
 * дня»), `traceRetentionBytes` (an explicit machine setting; no byte bound when it names none) and `traceRuns`
 * (twenty). The oldest records go first, whichever bound is reached first.
 */
export function rawRetentionOf(env: DraftEnv): { readonly days: number; readonly bytes: number | null; readonly runs: number } {
  let raw: Record<string, unknown> = {};
  try { raw = readRaw(settingsPath(env)); } catch { raw = {}; }
  const days = typeof raw['traceRetentionDays'] === 'number' && Number.isInteger(raw['traceRetentionDays']) && raw['traceRetentionDays'] >= 0
    ? raw['traceRetentionDays'] : DEFAULT_RAW_DAYS;
  const bytes = typeof raw['traceRetentionBytes'] === 'number' && Number.isInteger(raw['traceRetentionBytes']) && raw['traceRetentionBytes'] > 0
    ? raw['traceRetentionBytes'] : null;
  const runs = typeof raw['traceRuns'] === 'number' && Number.isInteger(raw['traceRuns']) && raw['traceRuns'] >= 1 && raw['traceRuns'] <= 1000
    ? raw['traceRuns'] : 20;
  return { days, bytes, runs };
}

function readRaw(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = withSpanSync('settings.read', { 'file.path': file }, (span) => {
      const held = readFileSync(file, 'utf8');
      span.setAttribute('file.bytes', Buffer.byteLength(held));
      return held;
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return {};
    throw new Error(`${file}: the settings cannot be read: ${(error as Error).message}`);
  }
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('it is not a JSON object');
    return value as Record<string, unknown>;
  } catch (error) {
    throw new Error(`${file}: the settings are not valid JSON (${(error as Error).message}); fix or remove the file and the wiki asks for the role again`);
  }
}

export function readInstallationSettings(env: DraftEnv): Record<string, unknown> {
  return readRaw(settingsPath(env));
}

/** Serialize updates made by the daemon and the local administration commands. */
export function updateInstallationSettings<T>(env: DraftEnv, change: (raw: Record<string, unknown>, save: () => void) => T): T {
  const file = settingsPath(env);
  return withSpanSync('settings.update', { 'file.path': file }, () => {
    mkdirSync(dirname(file), { recursive: true });
    return withExclusiveFileLock(file + '.lock', () => {
      const raw = readRaw(file);
      return change(raw, () => {
        const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
        try {
          writeFileSync(temporary, `${JSON.stringify(raw, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
          renameSync(temporary, file);
        } finally {
          rmSync(temporary, { force: true });
        }
      });
    });
  });
}

/** The settings as the file holds them; a missing file is a reader who was never asked. */
export function readSettings(env: DraftEnv, roles: readonly string[]): Settings {
  const raw = readRaw(settingsPath(env));
  const role = typeof raw['role'] === 'string' && roles.includes(raw['role']) ? raw['role'] : EVERY_ROLE;
  const pluginsUnconfined = typeof raw['pluginsUnconfined'] === 'boolean' ? raw['pluginsUnconfined'] : undefined;
  return { role, asked: raw['roleAsked'] === true, ...(pluginsUnconfined === undefined ? {} : { pluginsUnconfined }) };
}

/** The isolation answer this machine remembers; absent when nobody was asked. */
export function readPluginsUnconfined(env: DraftEnv): boolean | undefined {
  const held = readRaw(settingsPath(env))['pluginsUnconfined'];
  return typeof held === 'boolean' ? held : undefined;
}

/** Writes the isolation answer for this machine, keeping every other key of the file. */
export function writePluginsUnconfined(env: DraftEnv, unconfined: boolean): boolean {
  return updateInstallationSettings(env, (raw, save) => {
    raw['pluginsUnconfined'] = unconfined;
    save();
    return unconfined;
  });
}

/** Writes the role (and that the reader was asked), keeping every other key of the file. */
export function writeRole(env: DraftEnv, role: string, roles: readonly string[]): Settings {
  if (!roles.includes(role)) throw new Error(`"${role}" is not a role: the roles are ${roles.join(', ')}`);
  return updateInstallationSettings(env, (raw, save) => {
    raw['role'] = role;
    raw['roleAsked'] = true;
    save();
    return { role, asked: true };
  });
}

/** The language the machine speaks, when a person chose one on a first run (madarch-64o5.84); the same file as the role. */
export function readLanguage(env: DraftEnv): 'en' | 'ru' | undefined {
  const held = readRaw(settingsPath(env))['language'];
  return held === 'en' || held === 'ru' ? held : undefined;
}

/** Writes the language a first run chose, keeping every other key of the file. */
export function writeLanguage(env: DraftEnv, language: 'en' | 'ru'): 'en' | 'ru' {
  return updateInstallationSettings(env, (raw, save) => {
    raw['language'] = language;
    save();
    return language;
  });
}

/** Create an owner-only credential file and discard it if its registry entry cannot be saved. */
export function writeInstallationSecretFile(path: string, content: string, save: () => void): void {
  withSpanSync('settings.secret.create', { 'file.path': path }, () => {
    const folder = dirname(path);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const directory = lstatSync(folder);
    if (!directory.isDirectory() || (process.getuid !== undefined &&
        (directory.uid !== process.getuid() || (directory.mode & 0o777) !== 0o700))) {
      throw new Error(`The key directory ${folder} must be owned by the account and have mode 0700.`);
    }
    const fd = openSync(path, 'wx', 0o600);
    try {
      try { writeFileSync(fd, content); }
      finally { closeSync(fd); }
      save();
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
  });
}

/** Open an owned regular credential file without following a link at its path. */
export function readInstallationSecretFile(path: string, bytes: number): string | undefined {
  return withSpanSync('settings.secret.read', { 'file.path': path }, () => {
    let fd: number;
    try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.size !== bytes ||
          (process.getuid !== undefined && (file.uid !== process.getuid() || (file.mode & 0o777) !== 0o600))) {
        throw new Error(`The key at ${path} must be a valid, owned regular credential file with mode 0600.`);
      }
      return readFileSync(fd, 'utf8');
    } finally { closeSync(fd); }
  });
}
