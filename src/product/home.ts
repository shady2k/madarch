/**
 * Where madarch keeps its own things on a machine: the madarch home that
 * `MADARCH_HOME` names (else `~/madarch`), the products home under it, the
 * home of the person the process runs for, and the folder its throwaway folders
 * are made in.
 *
 * One module holds these four readings so no two callers disagree about them:
 * `madarch init` writes its drafts under the products home, the wizard installs
 * an agent's ACP adapter under the madarch home, beside them, and a renderer
 * makes its scratch folder where a run can still write.
 */
import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { withSpan, withSpanSync } from '../obs/trace.js';

/** The environment these homes are read from: the process's, or the caller's. */
export type DraftEnv = Readonly<Record<string, string | undefined>>;

/**
 * The person's home as this process reads it: the environment's `HOME`, which
 * is what `os.homedir()` reports when a process starts — and which is the only
 * one a run can point elsewhere, since Bun resolves `homedir()` once and a
 * preload cannot move it afterwards (madarch-1xq: what madarch writes must
 * follow the home a test run gives the process, not the account's own).
 */
export function homeFromEnv(env: DraftEnv = process.env): string {
  const named = env.HOME?.trim();
  return named !== undefined && named !== '' ? named : homedir();
}

/**
 * The madarch home: the folder `MADARCH_HOME` names, otherwise `~/madarch`.
 * A variable that names only spaces counts as unset, as everywhere in madarch.
 */
export function madarchHome(env: DraftEnv = process.env, home = homeFromEnv(env)): string {
  const named = env.MADARCH_HOME?.trim();
  if (named !== undefined && named !== '') return resolve(named);
  return join(home, 'madarch');
}

/**
 * The products home: the folder `--home` names when this command was given
 * one; otherwise `products` under the madarch home that `MADARCH_HOME`
 * names; otherwise `products` under `~/madarch`. An option or a variable
 * that names only spaces counts as unset, as everywhere in madarch.
 */
export function productsHome(env: DraftEnv, given?: string, home = homeFromEnv(env)): string {
  const named = given?.trim();
  if (named !== undefined && named !== '') return named;
  return join(madarchHome(env, home), 'products');
}

/**
 * The madarch home whose `settings.json` serves a products home: the folder that holds that products home. `madarch
 * init --home <products home>` writes its answer there, and every role serving that home reads it there.
 */
export function settingsHomeOf(productsHome: string): string {
  return dirname(productsHome);
}

/**
 * The environment the settings functions read for one products home: the caller's environment with `MADARCH_HOME`
 * naming the folder that holds that products home. Only the settings read use this copy; `MADARCH_HOME` itself stays
 * the account's madarch home for `tools/` and `agents/`.
 */
export function settingsEnvForProductsHome(productsHome: string, env: DraftEnv = process.env): DraftEnv {
  return { ...env, MADARCH_HOME: settingsHomeOf(productsHome) };
}

/**
 * The folder madarch makes its throwaway folders in (ALX-3957): `MADARCH_SCRATCH` when it names one, else the system's
 * temporary folder when that folder is still there, else `tmp` under the madarch home. A daemon started from a task run
 * keeps the task's `TMPDIR` after the platform deletes the folder it named, and `mkdtemp` under a folder that is gone
 * answers ENOENT (ALX-2962, ALX-3957): the answer here is a folder that exists, and the path itself says which of the
 * three it chose, so a log line or an error message shows where scratch landed. The folder is made when it is missing —
 * a parent that is gone is made with it — and a folder that cannot be made is one error that names it.
 */
export function scratchBase(env: DraftEnv = process.env): string {
  const named = env.MADARCH_SCRATCH?.trim();
  if (named !== undefined && named !== '') return made(resolve(named));
  const system = systemTemp(env);
  if (writableFolder(system)) return system;
  return made(join(madarchHome(env), 'tmp'));
}

/**
 * The system's temporary folder as one environment names it: `os.tmpdir()` reads the process's own variables only, so a
 * caller that names its environment — a test, a role — would otherwise be answered for the process's folder instead.
 */
function systemTemp(env: DraftEnv): string {
  const named = [env.TMPDIR, env.TMP, env.TEMP]
    .map((value) => value?.trim())
    .find((value): value is string => value !== undefined && value !== '');
  return named ?? tmpdir();
}

/** Whether the folder is a directory a run can write in: one that is gone, or is a file, is not. */
function writableFolder(folder: string): boolean {
  return withSpanSync('fs.stat', { 'file.path': folder }, () => {
    try {
      if (!statSync(folder).isDirectory()) return false;
      accessSync(folder, constants.W_OK);
      return true;
    } catch { return false; }
  });
}

/** Makes the folder and every parent it is missing, and names itself in the one error it can answer with. */
function made(folder: string): string {
  try {
    withSpanSync('fs.mkdir', { 'file.path': folder }, () => mkdirSync(folder, { recursive: true }));
  } catch (error) {
    const reason = (error as { code?: unknown }).code ?? (error instanceof Error ? error.message : String(error));
    throw new Error(`the scratch folder ${folder} could not be made (${String(reason)})`);
  }
  return folder;
}

/** A word a person can paste into a shell: quoted when a space or a quote would split it, and never altered otherwise. */
export function shellWord(word: string): string {
  const unsafe = [...word].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code <= 32 || code >= 127 || "'\"\\$`!*?()[]{}<>|&;#~".includes(character);
  });
  return unsafe ? `'${word.replaceAll("'", "'\\''")}'` : word;
}

function cliProfilesFolder(): string {
  const config = process.env.XDG_CONFIG_HOME || join(homeFromEnv(), '.config');
  return join(config, 'madarch', 'cli-profiles');
}

function activeCliProfilePath(): string {
  return join(cliProfilesFolder(), 'active.json');
}

/** A CLI profile belongs to the person's configuration and names one server origin. */
export function cliProfilePath(origin: string): string {
  return join(cliProfilesFolder(), createHash('sha256').update(origin).digest('hex') + '.json');
}

export async function readCliCredentialFile(file: string): Promise<string> {
  return await withSpan('auth.read-cli-credential', {}, () => readFile(file, 'utf8'));
}

/** Check the destination before asking the server to issue a one-time credential. */
export async function prepareCliCredentialFile(path: string): Promise<string> {
  if (path.trim() === '' || path.endsWith(sep) || path.endsWith('/')) {
    throw new Error('--token-file must name a file.');
  }
  const file = resolve(path);
  const folder = dirname(file);
  return await withSpan('auth.prepare-cli-credential', {}, async () => {
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await access(folder, constants.W_OK | constants.X_OK);
      const existing = await lstat(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (existing !== undefined && !existing.isFile() && !existing.isSymbolicLink()) {
        throw new Error('Expected a file destination.');
      }
    } catch {
      throw new Error('--token-file must name a writable destination in a directory.');
    }
    return file;
  });
}

export async function writeCliCredentialFile(file: string, data: string): Promise<void> {
  await withSpan('auth.write-cli-credential', {}, async () => {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = file + '.' + randomUUID();
    const handle = await open(temporary, 'wx', 0o600);
    try {
      try { await handle.writeFile(data + '\n'); }
      finally { await handle.close(); }
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }); }
  });
}

/** Remember a server even when its credential lives in a caller-supplied file. */
export async function saveActiveCliOrigin(origin: string): Promise<void> {
  await withSpan('auth.write-active-cli-origin', {}, async () => {
    await writeCliCredentialFile(activeCliProfilePath(), JSON.stringify({ origin }));
  });
}

export async function saveCliProfile(origin: string, token: string): Promise<void> {
  const file = cliProfilePath(origin);
  await withSpan('auth.write-cli-profile', {}, async () => {
    await writeCliCredentialFile(file, JSON.stringify({ origin, token }));
    await saveActiveCliOrigin(origin);
  });
}

export async function deleteCliProfile(origin: string): Promise<void> {
  await withSpan('auth.delete-cli-profile', {}, async () => {
    await rm(cliProfilePath(origin), { force: true });
    if (await readActiveCliServer() === origin) await rm(activeCliProfilePath(), { force: true });
  });
}

export async function readActiveCliServer(): Promise<string | undefined> {
  const saved = await readCliCredentialFile(activeCliProfilePath()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (saved === undefined) return undefined;
  let pointer: { origin?: unknown } | null;
  try { pointer = JSON.parse(saved); } catch { return undefined; }
  return typeof pointer?.origin === 'string' && pointer.origin !== '' ? pointer.origin : undefined;
}
