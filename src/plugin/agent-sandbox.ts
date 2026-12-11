import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fillBwrapArguments } from './sandbox.js';
import { darwinFillProfile } from './sandbox-darwin.js';
import { runtimeSandbox } from './elf-runtime.js';
import { selfCommand } from '../product/self-command.js';
import { withSpanSync } from '../obs/trace.js';
import type { AcpAgentSpec, ConnectAcpOptions } from '../fill/acp.js';

let warned = false;
interface AgentLaunch {
  readonly command: string;
  readonly args: string[];
  readonly env: Readonly<Record<string, string>>;
  readonly confined: boolean;
  readonly dispose?: () => void;
}

let sourceCli: Promise<string> | undefined;

function failure(message: string): Error {
  return new Error(`src/plugin/agent-sandbox.ts:23 (${import.meta.path}): ${message}`);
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
  const bwrap = linux ? Bun.which('bwrap') ?? (existsSync('/run/current-system/sw/bin/bwrap') ? '/run/current-system/sw/bin/bwrap' : null) : null;
  const macSandbox = '/usr/bin/sandbox-exec';
  if (!unconfined && linux && bwrap === null) throw failure('The fill requires bubblewrap (bwrap) on Linux.');
  if (!unconfined && mac && !existsSync(macSandbox)) throw failure('The fill requires sandbox-exec on macOS.');
  if (!unconfined && !linux && !mac) throw failure(`There is no OS sandbox for ${process.platform}.`);

  const bash = Bun.which('bash');
  if (bash === null) throw failure('The fill requires bash.');
  const compiled = selfCommand([]).args.length === 0;
  const bundle = compiled ? undefined : await sourceCliText();
  const support = !unconfined && linux && compiled ? undefined : withSpanSync('fs.mkdir', {}, () => mkdtempSync(join(tmpdir(), 'madarch-agent-runtime-')));
  const dispose = support === undefined ? undefined : () => withSpanSync('fs.remove', {}, () => rmSync(support, { recursive: true, force: true }));
  try {
    const sandboxBin = !unconfined && linux ? '/runtime' : support!;
    const use = (command: string, args: string[], env: Record<string, string>): AgentLaunch => ({
      command, args, env, confined: !unconfined, ...(dispose === undefined ? {} : { dispose }),
    });
    const mounts: { source: string; destination: string }[] = [];
    const executables = new Set<string>();
    const addFile = (source: string, destination = source, canExecute = false) => {
      const actual = realpathSync(source);
      mounts.push({ source: actual, destination });
      if (canExecute) executables.add(actual);
    };
    const runtimePath = !unconfined && linux ? '/runtime/bun' : runtime;
    if (!unconfined && linux) addFile(runtime, runtimePath, true);
    else executables.add(runtime);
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
      else executables.add(realpathSync(cliFile));
    }

    const realAgent = realpathSync(executable);
    const packageEnd = realAgent.indexOf('/node_modules/');
    const adapterPackage = packageEnd === -1 ? undefined : realAgent.slice(0, packageEnd + '/node_modules'.length);
    if (adapterPackage !== undefined) addFile(adapterPackage);
    addFile(realAgent, realAgent, true);
    addFile(bash, !unconfined && linux ? '/bin/bash' : realpathSync(bash), true);
    const executableDirs = new Set([sandboxBin, '/bin', '/usr/bin']);
    if (!unconfined) {
      for (const name of ['sh', 'node', 'env']) {
        const tool = Bun.which(name);
        if (tool === null) continue;
        const destination = linux ? (name === 'env' ? '/usr/bin/env' : `/bin/${name}`) : tool;
        addFile(tool, destination, true);
        executableDirs.add(dirname(destination));
      }
      for (const file of ['/etc/resolv.conf', '/etc/nsswitch.conf', '/etc/hosts', '/etc/ssl/certs']) {
        if (existsSync(file)) addFile(file);
      }
    }
    for (const word of spec.args ?? []) {
      if (!isAbsolute(word) || !existsSync(word) || word === realAgent) continue;
      const file = withSpanSync('fs.stat', { 'file.path': word }, () => statSync(word).isFile());
      if (file) addFile(word);
    }

    const env: Record<string, string> = {
      PATH: unconfined ? `${sandboxBin}:${dirname(bash)}:${process.env.PATH ?? ''}` : [...executableDirs].join(':'),
      LANG: 'C.UTF-8', HOME: cwd, TMPDIR: cwd, PWD: cwd, SHELL: !unconfined && linux ? '/bin/bash' : bash,
    };
    for (const name of ['MADARCH_API_URL', 'MADARCH_RUN_TOKEN']) {
      const value = options.env?.[name];
      if (value !== undefined) env[name] = value;
    }
    const command = [realAgent, ...(spec.args ?? [])];
    if (unconfined) {
      return use(executable, [...(spec.args ?? [])], env);
    }
    if (mac) {
      return use(macSandbox, ['-p', darwinFillProfile(realpathSync(cwd), mounts.map(mount => mount.source), [...executables]), '--', ...command], env);
    }

    const loader = runtimeSandbox(runtime, process.env);
    const runtimeMounts = new Set(['/nix/store', '/lib', '/lib64', '/usr/lib']);
    for (const tool of executables) {
      const dependencies = runtimeSandbox(tool, process.env);
      for (const mount of dependencies.mounts) runtimeMounts.add(mount);
      Object.assign(env, dependencies.environment);
    }
    Object.assign(env, loader.environment);
    return use(bwrap!, fillBwrapArguments(loader, { cwd, mounts, command, runtimeMounts: [...runtimeMounts] }), env);
  } catch (error) {
    dispose?.();
    throw error;
  }
}
