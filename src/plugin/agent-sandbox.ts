import { ATTEMPT_CONTEXT_FIELDS } from '../operations/attempt-context.js';
import { FACTS_FILE } from '../fill/attempt-paths.js';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fillBwrapArguments } from './sandbox.js';
import { darwinFillProfile } from './sandbox-darwin.js';
import { runtimeSandbox } from './elf-runtime.js';
import { bwrapForUse } from './bwrap-install.js';
import { selfCommand } from '../product/self-command.js';
import { withSpanSync } from '../obs/trace.js';
import type { AcpAgentSpec, ConnectAcpOptions } from '../fill/acp.js';

let warned = false;
interface AgentLaunch {
  readonly command: string;
  readonly args: string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly dispose?: () => void;
  readonly confinement?: 'linux' | 'darwin';
  readonly opaqueCredentials: boolean;
}

let sourceCli: Promise<string> | undefined;
const certificateEnvs = ['SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE'];
const linuxCertificates = '/etc/ssl/certs';
const proxyEnvs = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY'];
const baseEnvs = [...ATTEMPT_CONTEXT_FIELDS, ...certificateEnvs, ...proxyEnvs,
  ...proxyEnvs.map(name => name.toLowerCase())];

function failure(message: string): Error {
  return new Error(`${import.meta.path}:28: ${message}`);
}

function seedOmpState(hostHome: string, home: string): boolean {
  const path = '.omp/agent/agent.db';
  const source = join(hostHome, path);
  const destination = join(home, path);
  // Omp updates SQLite during startup. Read a snapshot so committed WAL entries
  // are included and updates in the sandbox stay in its private home.
  return withSpanSync('fs.copy', { 'file.path': source }, () => {
    if (!existsSync(source)) return false;
    try {
      const db = new Database(source, { readonly: true });
      try {
        mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
        writeFileSync(destination, db.serialize(), { mode: 0o600, flag: 'wx' });
        return true;
      } finally {
        db.close();
      }
    } catch (error) {
      throw failure(`Could not prepare the omp state from ${source}: ${(error as Error).message}`);
    }
  });
}

function sourceCliText(): Promise<string> {
  sourceCli ??= (async () => {
    const build = await Bun.build({ entrypoints: [join(import.meta.dir, '../product/fill-sandbox-entry.ts')], target: 'bun' });
    const output = build.outputs[0];
    if (!build.success || output === undefined) throw failure('Unable to bundle the fill CLI for the sandbox.');
    return await output.text();
  })();
  return sourceCli;
}

export async function fillAgentLaunch(
  spec: AcpAgentSpec,
  executable: string,
  options: ConnectAcpOptions,
): Promise<AgentLaunch> {
  const mode = process.env.MADARCH_FILL_SANDBOX;
  if (mode !== undefined && mode !== 'off') throw failure('MADARCH_FILL_SANDBOX accepts only unset or off.');
  const unconfined = mode === 'off';
  if (unconfined && !warned) {
    warned = true;
    process.stderr.write('WARNING: fill agents run without OS confinement and can access the host filesystem and network.\n');
  }

  const { cwd } = options;
  const runtime = realpathSync(process.execPath);
  const linux = process.platform === 'linux';
  const mac = process.platform === 'darwin';
  const macSandbox = '/usr/bin/sandbox-exec';
  const bwrap = !unconfined && linux ? Bun.which('bwrap')
    ?? (existsSync('/run/current-system/sw/bin/bwrap') ? '/run/current-system/sw/bin/bwrap'
      : (await bwrapForUse({ installedOnly: true })).binary) : undefined;
  if (!unconfined && mac && !existsSync(macSandbox)) throw failure('The fill requires sandbox-exec on macOS.');
  if (!unconfined && !linux && !mac) throw failure(`There is no OS sandbox for ${process.platform}.`);

  const bash = Bun.which('bash');
  if (bash === null) throw failure('The fill requires bash.');
  const compiled = selfCommand([]).args.length === 0;
  const bundle = compiled ? undefined : await sourceCliText();
  const support = !unconfined && linux && compiled ? undefined : withSpanSync('fs.mkdir', {}, () => mkdtempSync(join(tmpdir(), 'madarch-agent-runtime-')));
  let home: string | undefined;
  const dispose = () => withSpanSync('fs.remove', {}, () => {
    for (const folder of [support, home]) {
      if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
    }
  });
  try {
    let opaqueCredentials = unconfined;
    const sandboxBin = !unconfined && linux ? '/runtime' : support!;
    const use = (command: string, args: string[], env: AgentLaunch['env'], confinement?: AgentLaunch['confinement']): AgentLaunch => ({
      command, args, env, dispose, opaqueCredentials, ...(confinement === undefined ? {} : { confinement }),
    });
    const mounts: { source: string; destination: string }[] = [];
    const executables = new Set<string>();
    const addFile = (source: string, destination = source, canExecute = false) => {
      const actual = realpathSync(source);
      mounts.push({ source: actual, destination });
      if (canExecute) executables.add(actual);
    };
    const runtimePath = !unconfined && linux ? '/runtime/bun' : runtime;
    if (!unconfined && linux && !compiled) addFile(runtime, runtimePath, true);
    if (!unconfined && mac) addFile(runtime, runtime, true);
    const cliPath = join(sandboxBin, 'madarch');
    const cliFile = support === undefined ? cliPath : join(support, 'madarch');
    if (!unconfined && linux && compiled) addFile(runtime, cliPath, true);
    else {
      const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
      if (compiled) {
        withSpanSync('fs.write', {}, () => writeFileSync(cliFile, `#!${bash}\nexec ${quote(runtime)} "$@"\n`, { mode: 0o500 }));
      } else {
        const entry = join(support!, 'madarch-fill.js');
        const entryPath = join(sandboxBin, 'madarch-fill.js');
        withSpanSync('fs.write', {}, () => writeFileSync(entry, bundle!, { mode: 0o400 }));
        addFile(entry, entryPath);
        withSpanSync('fs.write', {}, () => writeFileSync(cliFile, `#!${!unconfined && linux ? '/bin/bash' : bash}\nexec ${quote(runtimePath)} ${quote(entryPath)} "$@"\n`, { mode: 0o500 }));
      }
      if (!unconfined && linux) addFile(cliFile, cliPath);
      else if (!unconfined) addFile(cliFile, cliFile, true);
    }

    if (unconfined) {
      const inherited = options.exactEnv ? options.env : { ...process.env, ...options.env };
      return use(executable, [...(spec.args ?? [])], {
        ...inherited,
        HOME: inherited?.HOME ?? homedir(),
        PATH: [sandboxBin, inherited?.PATH ?? process.env.PATH, dirname(bash)].filter(Boolean).join(delimiter),
      });
    }

    const realAgent = realpathSync(executable);
    const packageEnd = realAgent.indexOf('/node_modules/');
    const adapterPackage = packageEnd === -1 ? undefined : realAgent.slice(0, packageEnd + '/node_modules'.length);
    if (adapterPackage !== undefined) addFile(adapterPackage);
    addFile(realAgent, realAgent, true);
    addFile(bash, linux ? '/bin/bash' : realpathSync(bash), true);
    const executableDirs = new Set([sandboxBin, '/bin', '/usr/bin']);
    if (mac) executableDirs.add(dirname(bash));
    for (const name of ['sh', 'node', 'env', ...(compiled ? ['bun'] : [])]) {
      const tool = Bun.which(name);
      if (tool === null || (name === 'bun' && realpathSync(tool) === runtime)) continue;
      const destination = linux ? (name === 'env' ? '/usr/bin/env' : name === 'bun' ? '/runtime/bun' : `/bin/${name}`) : tool;
      addFile(tool, destination, true);
      executableDirs.add(dirname(destination));
    }
    if (mac && !compiled) executableDirs.add(dirname(process.execPath));
    if (linux) {
      for (const file of ['/etc/resolv.conf', '/etc/nsswitch.conf', '/etc/hosts']) {
        if (existsSync(file)) addFile(file);
      }
      if (existsSync(linuxCertificates)) {
        // Bind each certificate at the path a TLS client opens. Binding the
        // directory would keep links into /etc/static dangling on NixOS.
        for (const entry of readdirSync(linuxCertificates, { withFileTypes: true })) {
          const path = join(linuxCertificates, entry.name);
          if (entry.isDirectory() || (existsSync(path) && statSync(path).isFile())) addFile(path);
        }
      }
    }

    const hostHome = options.env?.HOME ?? homedir();
    const realHome = existsSync(hostHome) ? realpathSync(hostHome) : resolve(hostHome);
    home = mkdtempSync(join(tmpdir(), 'madarch-agent-home-'));
    if (spec.id === 'omp' && seedOmpState(hostHome, home)) opaqueCredentials = true;
    const privateDirectory = (actual: string) => {
      const within = relative(actual, realHome);
      if (within === '' || (within !== '..' && !within.startsWith('../') && !isAbsolute(within))) {
        throw failure(`The directory ${actual} would expose the agent operator's home.`);
      }
    };
    for (const path of spec.fillAccess?.homePaths ?? []) {
      const source = join(hostHome, path);
      if (!existsSync(source)) continue;
      opaqueCredentials = true;
      const actual = realpathSync(source);
      if (statSync(actual).isDirectory()) privateDirectory(actual);
      const destination = join(home, path);
      if (mac) {
        mkdirSync(dirname(destination), { recursive: true });
        symlinkSync(actual, destination);
      }
      addFile(actual, destination);
    }
    const args = [...(spec.args ?? [])];
    for (const [index, word] of args.entries()) {
      if (spec.id === 'prime-agent' && args[index - 1] === '--daemon-socket') {
        if (!isAbsolute(word) || !statSync(word, { throwIfNoEntry: false })?.isSocket()) {
          throw failure(`The prime-agent daemon socket is missing or invalid at ${word}.`);
        }
        addFile(word);
        continue;
      }
      if (!isAbsolute(word) || !existsSync(word) || word === realAgent) continue;
      const stat = withSpanSync('fs.stat', { 'file.path': word }, () => statSync(word));
      if (stat.isFile()) addFile(word);
      if (stat.isDirectory() && spec.id === 'omp' && args[index - 1] === '--extension') {
        privateDirectory(realpathSync(word));
        addFile(word);
      }
    }
    const env: Record<string, string> = {
      PATH: [...executableDirs].join(delimiter),
      LANG: 'C.UTF-8', HOME: home, TMPDIR: cwd, PWD: cwd, SHELL: linux ? '/bin/bash' : bash,
    };
    for (const name of [...baseEnvs, ...(spec.fillAccess?.environment ?? [])]) {
      // These values could alter the sandbox supervisor itself before it confines the child.
      if (Object.hasOwn(env, name) || name === 'GLIBC_TUNABLES'
        || ['LD_', 'DYLD_', 'NIX_LD'].some(prefix => name.startsWith(prefix))) continue;
      const value = options.env?.[name];
      if (value !== undefined) env[name] = value;
    }
    if (linux && env.SSL_CERT_FILE === undefined) {
      const bundle = process.env.SSL_CERT_FILE ?? process.env.NIX_SSL_CERT_FILE;
      if (bundle !== undefined && isAbsolute(bundle) && statSync(bundle, { throwIfNoEntry: false })?.isFile()) {
        env.SSL_CERT_FILE = bundle;
      }
    }
    for (const name of certificateEnvs) {
      const value = env[name];
      for (const path of name === 'SSL_CERT_DIR' ? (value ?? '').split(delimiter) : [value ?? '']) {
        if (!isAbsolute(path) || !existsSync(path)) continue;
        const stat = statSync(path);
        if (name === 'SSL_CERT_DIR' && stat.isDirectory()) {
          if (linux && resolve(path) === linuxCertificates) continue;
          privateDirectory(realpathSync(path));
          addFile(path);
        } else if (name !== 'SSL_CERT_DIR' && stat.isFile()) addFile(path);
      }
    }
    Object.assign(env, spec.fillProfile?.environment?.(env));
    env.NO_PROXY = env.no_proxy = [env.no_proxy ?? env.NO_PROXY, '127.0.0.1'].filter(Boolean).join(',');
    const command = [realAgent, ...args];
    if (mac) {
      return use(macSandbox, ['-p', darwinFillProfile(realpathSync(cwd), mounts.map(mount => mount.source), [...executables],
        adapterPackage === undefined ? [] : [realpathSync(adapterPackage)], realpathSync(home)), '--', ...command], env, 'darwin');
    }

    const loader = runtimeSandbox(runtime, process.env);
    const runtimeMounts = new Set(['/nix/store', '/lib', '/lib64', '/usr/lib']);
    for (const tool of executables) {
      const dependencies = runtimeSandbox(tool, process.env);
      for (const mount of dependencies.mounts) runtimeMounts.add(mount);
      Object.assign(env, dependencies.environment);
    }
    Object.assign(env, loader.environment);
    return use(bwrap!, fillBwrapArguments(loader, { cwd, home, mounts, command, runtimeMounts: [...runtimeMounts] }), env, 'linux');
  } catch (error) {
    dispose();
    throw error;
  }
}

const FACTS_BYTES = 512 * 1024;

/** Create the output area before the sandbox starts and collect it once after its writers stop. */
export function attemptOutput(workspace: string): () => Buffer {
  const directory = join(workspace, 'out');
  const original = withSpanSync('fill.agent.output-area', {}, () => {
    mkdirSync(directory, { mode: 0o700 });
    return lstatSync(directory);
  });
  let collected = false;
  return () => withSpanSync('fill.agent.read-output', {}, () => {
    if (collected) throw new Error('Attempt output was already collected.');
    collected = true;
    const current = lstatSync(directory);
    if (!current.isDirectory() || current.dev !== original.dev || current.ino !== original.ino) {
      throw new Error('The attempt output directory was replaced.');
    }
    const file = join(workspace, FACTS_FILE);
    let fd: number;
    try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Buffer.alloc(0);
      throw error;
    }
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.size > FACTS_BYTES) {
        throw new Error('Use a regular file with one link and at most 512 KiB.');
      }
      const bytes = Buffer.alloc(opened.size + 1);
      const count = readSync(fd, bytes, 0, bytes.length, 0);
      if (count !== opened.size || fstatSync(fd).size !== count) throw new Error('The attempt output changed during collection.');
      return bytes.subarray(0, count);
    } finally { closeSync(fd); }
  });
}
