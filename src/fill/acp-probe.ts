/**
 * Which coding agents connect over ACP on this machine, and how a machine that
 * lacks one gets it (decision 0026: the fill drives agents over the Agent
 * Client Protocol; the owner's decision of 2026-10-19 recorded on
 * madarch-tzte.6: madarch finds the installed agents, says whether each is
 * signed in, and offers a missing adapter's install into its own folder). The
 * probe starts each candidate adapter, completes the `initialize` handshake
 * and stops — it sends no prompt, so it spends no tokens and touches no
 * repository.
 *
 * The catalogue below is the machine-independent half: which agent, the
 * command that starts it as an ACP server, how a machine without it would be
 * installed and how large that install is, where the agent keeps its own
 * sign-in, and — for an agent whose client reads one — the environment
 * variable its API key comes from. The adapters are the ones the protocol's
 * own registry (agentclientprotocol.com, its get-started page, read 2026-10-18)
 * lists. omp is the exception: it speaks ACP from its own binary (`omp acp`)
 * and is not in the registry. Nothing here installs anything: the install is
 * `src/fill/acp-install.ts`, and it runs only when a person says yes.
 *
 * Two sizes are kept for every npm adapter, because the package's own figure
 * misleads a person deciding on an install: `unpackedBytes` is what the
 * registry says the package alone unpacked to, and `installedBytes` is what
 * the install really costs with its dependencies, measured on a real machine
 * (madarch-tzte.22.4's walk, 2026-10-19) and about 160× to 264× larger.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { withSpanSync } from '../obs/trace.js';
import { delimiter, dirname, join } from 'node:path';
import { madarchHome, homeFromEnv, type DraftEnv } from '../product/home.js';
import { ATTEMPT_CONTEXT_FIELDS } from '../operations/attempt-context.js';
import { AGENT_API_KEY_ENV } from '../product/fill-agents.js';
import { connectAcpAgent, resolveExecutable, type AcpConnection, type AcpFillProfile } from './acp.js';
import { primeRuntime } from './prime-runtime.js';

/**
 * Where an agent keeps its own sign-in on this machine. Only the presence of
 * the file is ever checked: madarch neither reads nor stores an agent's
 * credentials, and the wizard says so beside the agent's name.
 */
type AcpAdapterLoginStore =
  | { kind: 'files'; paths: readonly string[]; detail: string }
  | { kind: 'none'; detail: string };

/**
 * Whether an agent's authorization is configured on this machine, as far as
 * madarch may tell without reading a secret: `configured` when one signal
 * madarch knows is there, `missing` when every signal it knows was looked for
 * and none is, `unknown` when a signal could not be evaluated (an unreadable
 * settings file, or an agent whose store madarch does not know).
 */
export type AcpAuthState = 'configured' | 'missing' | 'unknown';

/** One answer about an agent's authorization, with a safe label of the signal that gave it. */
export interface AcpAuthFinding {
  state: AcpAuthState;
  /** The signal that answered, as a person can check it: a file's path or an environment variable's name. Never a value. */
  source: string;
  /** One sentence a reader acts on, naming where madarch looked. It never holds a secret or a fragment of one. */
  detail: string;
}

/** How an agent is installed: an npm package, or a program that carries ACP itself. */
type AcpAdapterInstall =
  | {
    kind: 'npm';
    package: string;
    /** The version madarch pins: the wizard installs exactly this one. */
    version: string;
    /** What the package alone unpacks to, as the registry reports it. */
    unpackedBytes: number;
    /** What the install costs with its dependencies, measured on a real machine. */
    installedBytes?: number;
    /** Where the figure comes from. */
    sizeEvidence: string;
  }
  | { kind: 'bundled'; program: string; note: string };

/** One agent's way to ACP, and how a machine without it would get it. */
export interface AcpAdapterCatalogueEntry {
  /** A stable id, as the wizard and reports name the agent. */
  id: string;
  usageAccounting?: import('./acp.js').AcpUsageAccounting;
  /** The name a reader knows the agent by. */
  label: string;
  /** The fill's own agent kind this adapter runs; absent when the fill cannot drive it yet. */
  fillAgent?: 'claude' | 'codex' | 'omp';
  /** The commands that start it as an ACP server, most current first. */
  launches: readonly {
    binary: string;
    args: readonly string[];
    /** The platform and version exercised through this executable's real shell. */
    fillProfile?: AcpFillProfile;
  }[];
  /** Builds machine-owned launch arguments and the complete child environment when the adapter requires them. */
  machineLaunch?: (options: { env: DraftEnv; cwd: string }) => { args: readonly string[]; env: Readonly<Record<string, string>> };
  /**
   * Extra arguments the machine's own settings add to the ordinary launch, without replacing its environment: the model
   * a free gateway offers and the extension that reads it (ALX-3124). The child still inherits the process's environment,
   * so the agent keeps the sign-in under its own home.
   */
  launchArgs?: (env: DraftEnv) => readonly string[];
  /**
   * The files a launch reads beside its arguments, written before every start: a session the fill drives reads the same
   * settings on every machine, so what the adapter does with a turn does not depend on the person's own setup.
   */
  launchFiles?: (env: DraftEnv) => readonly { path: string; content: string }[];
  /** How it is installed. */
  install: AcpAdapterInstall;
  /** Where the agent keeps its own sign-in, or that it keeps none madarch knows. */
  login: AcpAdapterLoginStore;
  /**
   * The check of the authorization the agent's own client reads beyond its sign-in file, when madarch knows one. The
   * catalogue names it, so both surfaces (the probe and the wiki's offers) ask the same question of the same places.
   */
  auth?: 'claude-host';
  /** The environment variables the agent's client reads an API key from, when it reads one. Names only, never values. */
  apiKeyEnvs?: readonly string[];
  /** Additional provider environment and home paths read by a confined adapter. */
  confinedAuth?: { readonly environment?: readonly string[]; readonly homePaths?: readonly string[] };
  /** Where the claim that this agent speaks ACP, and how it is installed, comes from. */
  evidence: string;
}

const CODEX_ADAPTER_VERSION = '2.2.2';
const CLAUDE_ADAPTER_VERSION = '0.93.0';
const OMP_ADAPTER_VERSION = '18.12.6';

/** The agents the fill considers, in the order a report lists them. */
export const ACP_ADAPTERS: readonly AcpAdapterCatalogueEntry[] = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    fillAgent: 'claude',
    launches: [
      { binary: 'claude-agent-acp', args: [], fillProfile: {
        platform: 'linux', version: CLAUDE_ADAPTER_VERSION, mode: { id: 'mode', value: 'default' },
      } },
      { binary: 'claude-code-acp', args: [], fillProfile: {
        platform: 'linux', version: '0.16.2', mode: { id: 'mode', value: 'default' },
        permissionKindFromCall: true,
      } },
    ],
    install: {
      kind: 'npm',
      package: '@agentclientprotocol/claude-agent-acp',
      version: CLAUDE_ADAPTER_VERSION,
      unpackedBytes: 1_956_577,
      installedBytes: 313_672_155,
      sizeEvidence: 'measured with du -sb on the installed tree on 2026-10-19 (madarch-tzte.22.4): 313 672 155 B, of which node_modules holds 311 715 578 B (@anthropic-ai/claude-agent-sdk 0.3.300, @agentclientprotocol/sdk 1.9.0, diff 9.0.0, zod 4.6.7)',
    },
    login: {
      kind: 'files',
      paths: ['.claude/.credentials.json'],
      detail: 'Claude Code signs itself in, and keeps that sign-in in .claude/.credentials.json under the person\'s home; madarch checks only that the file is there, never what it holds.',
    },
    auth: 'claude-host',
    apiKeyEnvs: [AGENT_API_KEY_ENV.claude!, 'ANTHROPIC_AUTH_TOKEN'],
    confinedAuth: { environment: ['ANTHROPIC_BASE_URL'] },
    evidence: 'The ACP registry lists Claude Agent as @agentclientprotocol/claude-agent-acp (read 2026-10-18); the binary it installs is claude-agent-acp. The earlier Zed package @zed-industries/claude-code-acp 0.16.2 installs claude-code-acp, which the probe tries second. Claude Code and its Agent SDK read an API key from ANTHROPIC_API_KEY, which is how a person spends a key instead of a subscription.',
  },
  {
    id: 'codex',
    // TokenCount.ts in codex-acp v2.2.2 publishes per-prompt, mutually exclusive cache buckets.
    usageAccounting: { tokens: 'delta' },
    label: 'Codex',
    fillAgent: 'codex',
    launches: [{ binary: 'codex-acp', args: [], fillProfile: {
      platform: 'linux',
      version: CODEX_ADAPTER_VERSION,
      dependency: { entry: '@openai/codex/bin/codex.js', packageFile: '../package.json', version: '0.160.1' },
      // In 2.2.2 every other session mode sets networkAccess: false on each turn.
      // Select this mode after the ACP handshake through the mandatory OS launcher.
      mode: { id: 'mode', value: 'agent-full-access', select: true },
      environment(env) {
        const modelProvider = 'madarch_openai';
        const custom = env.OPENAI_BASE_URL && env.OPENAI_API_KEY;
        const config = {
          shell_environment_policy: {
            inherit: 'all',
            include_only: ['PATH', 'HOME', 'LANG', 'PWD', 'TMPDIR', 'SHELL',
              'NIX_LD', 'NIX_LD_LIBRARY_PATH', ...ATTEMPT_CONTEXT_FIELDS],
          },
          ...(custom ? { model_provider: modelProvider, model_providers: {
            [modelProvider]: { name: 'OpenAI-compatible', base_url: env.OPENAI_BASE_URL, wire_api: 'responses',
              env_key: 'OPENAI_API_KEY', supports_websockets: false },
          } } : {}),
        };
        return { CODEX_CONFIG: JSON.stringify(config), ...(custom ? { MODEL_PROVIDER: modelProvider } : {}) };
      },
    } }, { binary: 'codex-acp.js', args: [] }],
    install: {
      kind: 'npm',
      package: '@agentclientprotocol/codex-acp',
      version: CODEX_ADAPTER_VERSION,
      unpackedBytes: 1_748_544,
      installedBytes: 461_758_222,
      sizeEvidence: 'measured with du -sb on the installed tree on 2026-10-19 (madarch-tzte.22.4): 461 758 222 B, of which node_modules holds 460 009 678 B (@openai/codex ^0.160.1, @agentclientprotocol/sdk ^1.5.0, cross-spawn, diff, open, vscode-jsonrpc, zod)',
    },
    login: {
      kind: 'files',
      paths: ['.codex/auth.json'],
      detail: 'Codex signs itself in through codex login, and keeps that sign-in in .codex/auth.json under the person\'s home; madarch checks only that the file is there, never what it holds.',
    },
    apiKeyEnvs: [AGENT_API_KEY_ENV.codex!],
    confinedAuth: { environment: ['OPENAI_BASE_URL'] },
    evidence: 'The ACP registry lists Codex as @agentclientprotocol/codex-acp 2.2.2, whose binary is codex-acp (read 2026-10-18); its initialize answer advertises the api-key and chat-gpt sign-in methods (madarch-tzte.22.4 walk). The Codex CLI reads an API key from OPENAI_API_KEY.',
  },
  {
    id: 'omp',
    // OMP's ACP bridge computes the turn's delta before sending its prompt response.
    usageAccounting: { tokens: 'delta' },
    label: 'omp',
    fillAgent: 'omp',
    launches: [{ binary: 'omp', args: ['acp'], fillProfile: {
      platform: 'linux', version: OMP_ADAPTER_VERSION, mode: { id: 'mode', value: 'default' },
    } }],
    // A machine names the model and the gateway extension here, so a stand with no wizard runs the free model from the
    // first press: MADARCH_FILL_MODEL -> `--model`, MADARCH_OMP_EXTENSION -> `--extension` (owner's decision, 2026-12-07).
    launchArgs: (env) => [
      ...argumentOf('--model', env['MADARCH_FILL_MODEL']),
      ...argumentOf('--extension', env['MADARCH_OMP_EXTENSION']),
      '--config', ompAcpConfigPath(env),
      '--no-skills', '--no-rules', '--no-lsp',
    ],
    launchFiles: (env) => [{ path: ompAcpConfigPath(env), content: OMP_ACP_CONFIG }],
    install: {
      kind: 'npm',
      package: '@oh-my-pi/pi-coding-agent',
      version: OMP_ADAPTER_VERSION,
      unpackedBytes: 49_180_942,
      installedBytes: 1_040_656_290,
      sizeEvidence: 'measured with du -sb on the installed tree on the SkyPilot pod on 2026-10-23 (madarch-m38l.4): 1 040 656 290 B; the registry reports 49 180 942 B unpacked for the package alone. The program starts with #!/usr/bin/env bun, so the machine needs bun on PATH',
    },
    login: {
      kind: 'none',
      detail: 'omp keeps no sign-in of its own that madarch knows: it takes the model from this machine\'s setting (the wizard, or MADARCH_FILL_MODEL) and reads the gateway extension from MADARCH_OMP_EXTENSION; it authenticates with the provider keys under ~/.omp.',
    },
    confinedAuth: {
      homePaths: ['.omp/agent/config.yml', '.omp/agent/config.yaml', '.omp/agent/settings.json',
        '.omp/agent/models.yml', '.omp/agent/models.yaml', '.omp/agent/models.json', '.omp/agent/auth.json'],
      environment: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENROUTER_API_KEY',
        'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GIGACHAT_CREDENTIALS', 'GIGACHAT_SCOPE'],
    },
    evidence: 'Measured on the pod: omp 18.12.6 installed from npm answers an initialize handshake with protocolVersion 1 (omp 18.10.4 on the owner\'s machine the same); `omp --help` names `acp  Run omp as an ACP (Agent Client Protocol) server over stdio`. omp is not in the ACP registry.',
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    launches: [{ binary: 'opencode', args: ['acp'] }],
    install: {
      kind: 'npm',
      package: 'opencode-ai',
      version: '1.19.4',
      unpackedBytes: 7_852,
      installedBytes: 429_053_735,
      sizeEvidence: 'measured with du -sb on the installed tree on the SkyPilot pod on 2026-10-23 (madarch-m38l.4): 429 053 735 B; the wrapper package is 7 852 B unpacked and pulls the platform binary packages (the plain and the baseline build)',
    },
    login: { kind: 'files', paths: ['.local/share/opencode/auth.json'], detail: 'OpenCode signs itself in through opencode auth login and keeps that sign-in in .local/share/opencode/auth.json under the person\'s home; madarch checks only that the file is there, never what it holds.' },
    confinedAuth: { environment: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_BASE_URL',
      'OPENROUTER_API_KEY', 'OPENCODE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'] },
    evidence: 'Measured: `opencode acp` ("start ACP (Agent Client Protocol) server") installed from opencode-ai 1.19.4 answers an initialize handshake with protocolVersion 1, agentInfo OpenCode 1.19.4, and the auth method opencode-login (read 2026-10-23, madarch-m38l.4). OpenCode is in the ACP registry.',
  },
  {
    id: 'prime-agent',
    label: 'prime-agent',
    launches: [{ binary: 'prime-agent', args: [] }],
    machineLaunch: ({ env, cwd }) => {
      const runtime = primeRuntime(env);
      return {
        args: ['--mode', 'acp', '--offline', '--daemon-socket', runtime.socket, '--provider', runtime.provider, '--model', runtime.model, '--cwd', cwd],
        env: runtime.env,
      };
    },
    install: { kind: 'bundled', program: 'prime-agent', note: 'Install prime-agent on this machine from its trusted distribution.' },
    login: { kind: 'none', detail: 'prime-agent uses the machine-owned daemon runtime configured by MADARCH_PRIME_RUNTIME_READY; madarch reads only its allowlisted environment and never reads or stores credentials.' },
    evidence: 'prime-agent speaks ACP with --mode acp and connects to a machine-owned daemon socket. Its provider and model are configured explicitly; no fallback is used.',
  },
  {
    id: 'pi',
    label: 'pi',
    launches: [{ binary: 'pi-acp', args: [] }],
    install: {
      kind: 'npm',
      package: 'pi-acp',
      version: '0.0.34',
      unpackedBytes: 332_266,
      sizeEvidence: 'the registry\'s dist.unpackedSize for pi-acp 0.0.34 (read 2026-10-18); its install with dependencies was never measured, so no installed figure is shown',
    },
    login: { kind: 'none', detail: 'madarch does not know where pi keeps its sign-in, so the wizard cannot say whether it is signed in.' },
    evidence: 'The pi ACP bridge needs pi 0.81.0 or newer on PATH. pi has no ACP mode of its own.',
  },
 ];

/** Give the fill's model shell access inside the OS sandbox, with language evaluators disabled. */
const OMP_ACP_CONFIG = `# Written by madarch for the confined fill agent.
eval:
  js: false
  py: false
bash:
  enabled: true
`;

/** The overlay file one `omp` launch reads, in madarch's own folder for the agent. */
function ompAcpConfigPath(env: DraftEnv): string {
  return join(acpAgentFolder('omp', env), 'acp-config.yml');
}

/** One launch argument from a setting, and nothing when the setting is unset or blank. */
function argumentOf(flag: string, value: unknown): readonly string[] {
  return typeof value === 'string' && value.trim() !== '' ? [flag, value.trim()] : [];
}

/**
 * Resolves an adapter's machine-owned launch values, or its ordinary launch with the arguments the machine's settings
 * add to it. The environment is the machine's own either way, so an argument never costs the agent its sign-in; the
 * files a launch reads are written here, before the process starts.
 */
export function acpLaunchOf(entry: AcpAdapterCatalogueEntry, env: DraftEnv, cwd: string, ordinaryEnv: Readonly<Record<string, string>>, ordinaryArgs: readonly string[] = entry.launches[0]?.args ?? []): { args: readonly string[]; env: Readonly<Record<string, string>> } {
  if (entry.machineLaunch !== undefined) return entry.machineLaunch({ env, cwd });
  for (const file of entry.launchFiles?.(env) ?? []) prepareLaunchFile(file);
  return { args: [...ordinaryArgs, ...(entry.launchArgs?.(env) ?? [])], env: ordinaryEnv };
}

/**
 * The same launch's arguments, prepared for nothing: a caller that only needs to know whether an adapter can be started
 * writes no file, so asking for the page or checking a machine-owned launch leaves the disk as it found it.
 */
export function acpLaunchArgsOf(entry: AcpAdapterCatalogueEntry, env: DraftEnv, cwd: string, ordinaryEnv: Readonly<Record<string, string>>, ordinaryArgs: readonly string[] = entry.launches[0]?.args ?? []): { args: readonly string[]; env: Readonly<Record<string, string>> } {
  if (entry.machineLaunch !== undefined) return entry.machineLaunch({ env, cwd });
  return { args: [...ordinaryArgs, ...(entry.launchArgs?.(env) ?? [])], env: ordinaryEnv };
}

/** How many temporary files this process has written, so two preparations never name the same one. */
let preparedFiles = 0;

/**
 * Writes one file a launch reads, so that a session already running can never open a half-written one (ALX-3130): a
 * file whose bytes already stand is left alone — no truncation, no new inode — and a file that must change is written
 * beside itself and renamed into place, which is one atomic step on the machine's own filesystem.
 */
function prepareLaunchFile(file: { path: string; content: string }): void {
  let held: string | undefined;
  try { held = readFileSync(file.path, 'utf8'); } catch { held = undefined; }
  if (held === file.content) return;
  const temporary = `${file.path}.${String(process.pid)}.${String(preparedFiles++)}.tmp`;
  try {
    withSpanSync('fs.mkdir', { 'file.path': dirname(file.path) }, () => mkdirSync(dirname(file.path), { recursive: true }));
    withSpanSync('fs.write', { 'file.path': temporary }, () => writeFileSync(temporary, file.content));
    withSpanSync('fs.rename', { 'file.path': file.path }, () => renameSync(temporary, file.path));
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch { /* the temporary file is already gone */ }
    throw error;
  }
}

/** What the probe found for one agent. */
export interface AcpProbeFinding {
  id: string;
  label: string;
  /** The fill's own agent kind, when the fill can drive it. */
  fillAgent?: 'claude' | 'codex' | 'omp';
  /** `connected` answered initialize; `not-installed` no adapter is here; `failed` an adapter is here but did not connect. */
  status: 'connected' | 'not-installed' | 'failed';
  /** One sentence a reader acts on, naming the evidence for this machine. */
  detail: string;
  /** The program the probe started, resolved to its full path, when one was found. */
  executable?: string;
  /** Where that program was found: madarch's own folder, or the machine's PATH. */
  foundIn?: 'madarch' | 'path';
  /** The arguments the probe started it with. */
  args?: readonly string[];
  protocolVersion?: number;
  agentInfo?: { name?: string; title?: string; version?: string };
  authMethods?: readonly string[];
  /** Whether the agent's own authorization is configured, and where that was looked for. */
  auth: AcpAuthFinding;
  /** How a machine without it would get it; absent for an agent that is here. */
  install?: {
    /** The command that installs it by hand, pinned to the version madarch expects. */
    command: string;
    kind: 'npm' | 'bundled';
    package?: string;
    version?: string;
    /** What the package alone unpacks to. */
    unpackedBytes?: number;
    /** That figure as a person reads it (1.9 MiB). */
    unpackedSize?: string;
    /** What the install costs with its dependencies, when it was measured. */
    installedBytes?: number;
    /** That figure as a person reads it (299 MiB). */
    installedSize?: string;
    /** Where madarch installs it: its own folder, never a global one. */
    folder?: string;
    /** Whether madarch can run that install itself. */
    byMadarch: boolean;
    /** Why madarch will not run it, when it will not. */
    reason?: string;
  };
  /** The environment variables the agent's client reads an API key from. */
  apiKeyEnvs?: readonly string[];
  /** Where the claim that this agent speaks ACP comes from. */
  evidence: string;
}

/** The probe's answer: what it found, and where it looked. */
export interface AcpProbeReport {
  at: string;
  /** The PATH the probe searched. */
  path: string;
  /** madarch's own folder for the agents it installs, searched before PATH. */
  agentsFolder: string;
  findings: AcpProbeFinding[];
}

/** Where madarch installs the agents it fetches: `<madarch home>/agents`. */
export function madarchAgentsFolder(env: DraftEnv = process.env, home = homeFromEnv(env)): string {
  return join(madarchHome(env, home), 'agents');
}

/**
 * The name madarch's own folder carries for one agent: the agent the fill
 * drives (`claude`, `codex`, `omp` — the name the owner's decision uses), or
 * the catalogue's own id for an agent the fill cannot drive yet.
 */
function acpAgentFolderName(entry: Pick<AcpAdapterCatalogueEntry, 'id' | 'fillAgent'>): string {
  return entry.fillAgent ?? entry.id;
}

/** One agent's own folder under madarch's home: `<madarch home>/agents/<agent>`. */
export function acpAgentFolder(agent: string | Pick<AcpAdapterCatalogueEntry, 'id' | 'fillAgent'>, env: DraftEnv = process.env, home = homeFromEnv(env)): string {
  return join(madarchAgentsFolder(env, home), typeof agent === 'string' ? agent : acpAgentFolderName(agent));
}

/** Where an npm install into that folder puts the adapter's programs. */
export function acpAdapterBinFolder(folder: string): string {
  return join(folder, 'node_modules', '.bin');
}

/**
 * One word of a command a person reads and then runs in a shell, quoted for a
 * POSIX shell when it needs it. A folder is a path, and a home may hold a
 * space (`/srv/my home`) or a quote: unquoted, npm would take the halves of
 * such a folder as two arguments and install into the wrong place. A word of
 * letters, digits and the punctuation a path is made of stays as it is, so the
 * common command reads as a person would have typed it.
 */
function shellWord(value: string): string {
  if (value.length > 0 && /^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The command that installs one adapter into `folder`, pinned to the version
 * madarch expects. It is the same command a person reads in the wizard's
 * "install it by hand" line and the one madarch itself runs: a prefix install
 * into madarch's own folder, never a global one and never as root. Every word
 * that can come from the environment is quoted for a shell, since that line is
 * run by hand.
 */
export function adapterInstallCommand(entry: AcpAdapterCatalogueEntry, folder: string): string {
  if (entry.install.kind === 'bundled') return entry.install.note;
  return `npm install --prefix ${shellWord(folder)} ${shellWord(`${entry.install.package}@${entry.install.version}`)}`;
}

/**
 * The environment variables Claude Code's own client reads an authorization from, besides its sign-in file: an API key,
 * or a token minted elsewhere. madarch keeps the names and never a value.
 */
const CLAUDE_AUTH_ENV_NAMES: readonly string[] = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

/** The settings files Claude Code's own client reads under its config folder, in the order it reads them. */
const CLAUDE_SETTINGS_FILES: readonly string[] = ['settings.json', 'settings.local.json'];

/** Whether a path is there as a file. The file is never opened: its content is the person's own. */
function fileIsThere(path: string): boolean {
  return withSpanSync('fs.stat', { 'file.path': path }, () => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

/** Whether an environment value names a configured authorization: set and not empty. The value is never read out. */
function envIsSet(env: DraftEnv, name: string): boolean {
  const value = env[name];
  return typeof value === 'string' && value.trim() !== '';
}

/** What reading one host settings file told: absent, unreadable as a JSON object, or the object it holds. */
type HostSettings = { kind: 'absent' } | { kind: 'unreadable' } | { kind: 'held'; body: Record<string, unknown> };

/**
 * Reads one host settings file as JSON, and only as JSON: the body is never logged, and a file that is not a JSON object is
 * reported as unreadable without a fragment of its text. This is the person's own settings on this machine; a repository's
 * `.claude/settings.json` is never read, because the path is built from the host home or `CLAUDE_CONFIG_DIR` alone.
 */
function hostSettings(path: string): HostSettings {
  let text: string;
  try {
    text = withSpanSync('fs.read', { 'file.path': path }, (span) => {
      const held = readFileSync(path, 'utf8');
      span.setAttribute('file.bytes', Buffer.byteLength(held));
      return held;
    });
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unreadable' };
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch { return { kind: 'unreadable' }; }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return { kind: 'unreadable' };
  return { kind: 'held', body: body as Record<string, unknown> };
}

/** The name of the environment variable that names Claude Code's own config folder, and the folder under the home. */
const CLAUDE_CONFIG_DIR_ENV = 'CLAUDE_CONFIG_DIR';
const CLAUDE_CONFIG_FOLDER = '.claude';

/**
 * Where Claude Code keeps its own configuration: the folder `CLAUDE_CONFIG_DIR` names, or `.claude` under the home. The
 * named folder is trimmed like `homeFromEnv` and `madarchHome` trim theirs: a shell may pass `'/srv/claude '`, and the
 * credentials and settings files under it are looked for without that space.
 */
export function claudeConfigFolder(options: { home?: string; env?: DraftEnv } = {}): string {
  const env = options.env ?? process.env;
  const home = options.home ?? homeFromEnv(env);
  const named = env[CLAUDE_CONFIG_DIR_ENV];
  return typeof named === 'string' && named.trim() !== '' ? named.trim() : join(home, CLAUDE_CONFIG_FOLDER);
}

/**
 * Whether Claude Code's authorization is configured on this machine, as far as madarch may tell. Every signal is looked
 * for, so a broken or unreadable file never hides another one that is valid; nothing is executed and no secret is read:
 * the sign-in file is only stat'ed, `apiKeyHelper` is only recognised as a non-empty name (never run), and the values of
 * `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and of a settings file's `env` are never copied out.
 */
export function claudeAuthState(options: { home?: string; env?: DraftEnv } = {}): AcpAuthFinding {
  const env = options.env ?? process.env;
  const configFolder = claudeConfigFolder({ ...(options.home === undefined ? {} : { home: options.home }), env });
  const configured: { source: string; detail: string }[] = [];
  const unreadable: string[] = [];
  const credentials = join(configFolder, '.credentials.json');
  const credentialsThere = fileIsThere(credentials);
  const settings = CLAUDE_SETTINGS_FILES.map((file) => ({ path: join(configFolder, file), read: hostSettings(join(configFolder, file)) }));
  if (credentialsThere) {
    configured.push({ source: credentials, detail: `${credentials} is there, so Claude Code has a sign-in on this machine. madarch checks only that the file is there, never what it holds.` });
  }
  for (const name of CLAUDE_AUTH_ENV_NAMES) {
    if (envIsSet(env, name)) configured.push({ source: `env ${name}`, detail: `${name} is set in the agent's environment, so Claude Code's client reads its authorization from there. madarch keeps the name and never the key.` });
  }
  for (const { path, read } of settings) {
    if (read.kind === 'absent') continue;
    if (read.kind === 'unreadable') { unreadable.push(path); continue; }
    // A settings file is a person's own: a helper is recognised by its name and never run, and `env` values are never read out.
    if (typeof read.body['apiKeyHelper'] === 'string' && read.body['apiKeyHelper'].trim() !== '') {
      configured.push({ source: `${path} apiKeyHelper`, detail: `${path} names apiKeyHelper, so Claude Code takes its authorization from that helper. madarch recognises the name and never runs it.` });
    }
    const settingsEnv = read.body['env'];
    if (settingsEnv !== null && typeof settingsEnv === 'object' && !Array.isArray(settingsEnv)) {
      for (const name of CLAUDE_AUTH_ENV_NAMES) {
        const value = (settingsEnv as Record<string, unknown>)[name];
        if (typeof value === 'string' && value.trim() !== '') configured.push({ source: `${path} env.${name}`, detail: `${path} sets env.${name}, so Claude Code's client reads its authorization from there. madarch recognises the name and never reads the value.` });
      }
    }
  }
  if (configured.length > 0) return { state: 'configured', source: configured[0]!.source, detail: configured.map((one) => one.detail).join(' ') };
  if (unreadable.length > 0) {
    return {
      state: 'unknown',
      source: unreadable[0]!,
      detail: `${unreadable.join(' and ')} cannot be read as a JSON object, so madarch cannot tell whether it configures Claude Code's authorization; nothing else it looked for does. madarch reports no fragment of a settings file it could not read.`,
    };
  }
  const settingsPaths = CLAUDE_SETTINGS_FILES.map((file) => join(configFolder, file));
  return {
    state: 'missing',
    source: configFolder,
    detail: `nothing configures Claude Code's authorization here: ${credentials} is not there, ${CLAUDE_AUTH_ENV_NAMES.join(' and ')} are not set, and ${settingsPaths.join(' and ')} name neither apiKeyHelper nor env.${CLAUDE_AUTH_ENV_NAMES.join(' or env.')}. Claude Code signs itself in, and keeps that sign-in in ${credentials} under the person's home; madarch checks only that the file is there, never what it holds. Signing in is the agent's own step: madarch never asks for the person's agent credentials.`,
  };
}

/**
 * Whether one agent's authorization is configured on this machine: the one check both surfaces ask. An agent whose store
 * madarch does not know answers `unknown` rather than a guess; an agent with a host check the catalogue names asks it.
 */
export function acpAuthState(entry: Pick<AcpAdapterCatalogueEntry, 'login' | 'auth'>, options: { home?: string; env?: DraftEnv } = {}): AcpAuthFinding {
  if (entry.auth === 'claude-host') return claudeAuthState(options);
  if (entry.login.kind === 'none') return { state: 'unknown', source: 'none', detail: entry.login.detail };
  const env = options.env ?? process.env;
  const home = options.home ?? homeFromEnv(env);
  const login = entry.login;
  const wanted = login.paths.map((path) => join(home, path));
  const there = wanted.filter(fileIsThere);
  if (there.length > 0) return { state: 'configured', source: there[0]!, detail: `${there.join(', ')} is there, so ${login.detail}` };
  return { state: 'missing', source: wanted[0]!, detail: `nothing named ${wanted.join(' or ')} is there, so madarch sees no sign-in. ${login.detail} Signing in is the agent's own step: madarch never asks for the person's agent credentials.` };
}

/** The install offer of one entry, with the folder madarch would use on this machine. */
export function acpInstallOffer(entry: AcpAdapterCatalogueEntry, env: DraftEnv = process.env, home = homeFromEnv(env)): AcpProbeFinding['install'] {
  if (entry.install.kind === 'bundled') {
    return {
      command: entry.install.note,
      kind: 'bundled',
      byMadarch: false,
      reason: `${entry.label} carries ACP in its own program, so there is no package for madarch to install: ${entry.install.note}`,
    };
  }
  const folder = acpAgentFolder(entry, env, home);
  return {
    command: adapterInstallCommand(entry, folder),
    kind: 'npm',
    package: entry.install.package,
    version: entry.install.version,
    unpackedBytes: entry.install.unpackedBytes,
    unpackedSize: formatBytes(entry.install.unpackedBytes),
    ...(entry.install.installedBytes === undefined ? {} : { installedBytes: entry.install.installedBytes, installedSize: formatBytes(entry.install.installedBytes) }),
    folder,
    byMadarch: true,
  };
}

/**
 * Probe every candidate agent on this machine. Nothing is installed or
 * prompted. `adapters` replaces the catalogue, which is what a test needs to
 * hold the machine still; `home` and `env` say whose homes and which
 * environment the probe reads (madarch's agents folder is searched before
 * PATH, so an adapter madarch installed itself is what a person then gets).
 */
export async function probeAcpAgents(options: { cwd?: string; path?: string; timeoutMs?: number; adapters?: readonly AcpAdapterCatalogueEntry[]; home?: string; env?: DraftEnv } = {}): Promise<AcpProbeReport> {
  const env = options.env ?? process.env;
  const pathValue = options.path ?? env.PATH ?? '';
  const home = options.home ?? homeFromEnv(env);
  const cwd = options.cwd ?? process.cwd();
  const agentsFolder = madarchAgentsFolder(env, home);
  const findings: AcpProbeFinding[] = [];
  for (const entry of options.adapters ?? ACP_ADAPTERS) {
    try { acpLaunchArgsOf(entry, env, cwd, { PATH: pathValue }); } catch (error) {
      findings.push({ id: entry.id, label: entry.label, status: 'failed', detail: error instanceof Error ? error.message : String(error), auth: { state: 'unknown', source: 'none', detail: entry.login.detail }, install: acpInstallOffer(entry, env, home), evidence: entry.evidence });
      continue;
    }
    const install = acpInstallOffer(entry, env, home);
    const auth = acpAuthState(entry, { home, env });
    // madarch's own install of an adapter comes first: it is the version
    // pinned here, while whatever a person put on PATH may be another one.
    const ownBin = acpAdapterBinFolder(acpAgentFolder(entry, env, home));
    const searchPath = [ownBin, pathValue].filter((part) => part !== '').join(delimiter);
    // Both of the agent's names are looked for in madarch's folder first, and
    // only then on PATH: the version madarch pinned is the one that runs, even
    // when the agent's older name is the one it installed.
    const launch = entry.launches.map((candidate) => ({ ...candidate, executable: resolveExecutable(candidate.binary, ownBin), foundIn: 'madarch' as const })).find((candidate) => candidate.executable !== undefined)
      ?? entry.launches.map((candidate) => ({ ...candidate, executable: resolveExecutable(candidate.binary, pathValue), foundIn: 'path' as const })).find((candidate) => candidate.executable !== undefined);
    if (launch === undefined) {
      const names = entry.launches.map((candidate) => candidate.binary).join(' or ');
      findings.push({
        id: entry.id,
        label: entry.label,
        ...(entry.fillAgent === undefined ? {} : { fillAgent: entry.fillAgent }),
        status: 'not-installed',
        detail: `no ACP adapter for ${entry.label} is here: nothing named ${names} is executable on PATH (${JSON.stringify(pathValue)}) or in madarch's own folder ${ownBin}. ${entry.install.kind === 'npm' ? `To install it: ${install?.command} (${entry.install.package} ${entry.install.version}: ${formatBytes(entry.install.unpackedBytes)} unpacked, ${entry.install.installedBytes === undefined ? 'its install with dependencies not measured' : `about ${formatBytes(entry.install.installedBytes)} installed with its dependencies`})` : `To get it: ${install?.command}`}`,
        auth,
        install,
        ...(entry.apiKeyEnvs === undefined ? {} : { apiKeyEnvs: entry.apiKeyEnvs }),
        evidence: entry.evidence,
      });
      continue;
    }
    let connection: AcpConnection | undefined;
    // The files this launch reads are prepared once, after the adapter was found and inside the launch's own error
    // handling: a probe that cannot write an overlay reports this agent, and the agents beside it still answer.
    let resolvedLaunch: { args: readonly string[]; env: Readonly<Record<string, string>> };
    try {
      resolvedLaunch = acpLaunchOf(entry, env, cwd, { PATH: searchPath }, launch.args);
    } catch (error) {
      findings.push({
        id: entry.id,
        label: entry.label,
        ...(entry.fillAgent === undefined ? {} : { fillAgent: entry.fillAgent }),
        status: 'failed',
        detail: `${entry.label} has an ACP adapter at ${launch.executable} but its launch could not be prepared: ${error instanceof Error ? error.message : String(error)}`,
        executable: launch.executable!,
        foundIn: launch.foundIn,
        install,
        auth,
        ...(entry.apiKeyEnvs === undefined ? {} : { apiKeyEnvs: entry.apiKeyEnvs }),
        evidence: entry.evidence,
      });
      continue;
    }
    const primeArgs = resolvedLaunch.args;
    try {
      connection = await connectAcpAgent({ id: entry.id, command: launch.executable!, args: primeArgs }, { cwd, timeoutMs: options.timeoutMs, env: resolvedLaunch.env, exactEnv: entry.machineLaunch !== undefined });
      const initialized = await connection.initialize();
      const agentName = initialized.agentInfo?.name ?? entry.label;
      const agentVersion = initialized.agentInfo?.version;
      findings.push({
        id: entry.id,
        label: entry.label,
        ...(entry.fillAgent === undefined ? {} : { fillAgent: entry.fillAgent }),
        status: 'connected',
        detail: `${entry.label} connects over ACP: ${launch.binary} at ${launch.executable} answered initialize with protocol version ${initialized.protocolVersion}${agentVersion === undefined ? '' : ` (agent ${agentName} ${agentVersion})`}; no prompt was sent.`,
        executable: launch.executable!,
        foundIn: launch.foundIn,
        args: primeArgs,
        protocolVersion: initialized.protocolVersion,
        agentInfo: initialized.agentInfo,
        authMethods: initialized.authMethods.map((method) => method.id),
        auth,
        ...(entry.apiKeyEnvs === undefined ? {} : { apiKeyEnvs: entry.apiKeyEnvs }),
        evidence: entry.evidence,
      });
    } catch (error) {
      findings.push({
        id: entry.id,
        label: entry.label,
        ...(entry.fillAgent === undefined ? {} : { fillAgent: entry.fillAgent }),
        status: 'failed',
        detail: `${entry.label} has an ACP adapter at ${launch.executable} but it did not connect: ${error instanceof Error ? error.message : String(error)}`,
        executable: launch.executable!,
        foundIn: launch.foundIn,
        args: primeArgs,
        // An adapter that is there and does not connect is one madarch offers
        // to install again: one install of the pinned version is what fixes it.
        install,
        auth,
        ...(entry.apiKeyEnvs === undefined ? {} : { apiKeyEnvs: entry.apiKeyEnvs }),
        evidence: entry.evidence,
      });
    } finally {
      await connection?.close().catch(() => undefined);
    }
  }
  return { at: new Date().toISOString(), path: pathValue, agentsFolder, findings };
}

const AUTH_WORDS: Record<AcpAuthState, string> = {
  configured: 'configured',
  missing: 'missing',
  unknown: 'not known',
};

/** The report as a reader reads it: one block per agent, then what was not sent. */
export function formatAcpProbe(report: AcpProbeReport): string {
  // The two places searched, not a count of them: a reader whose adapter was
  // not found needs to see where the probe looked.
  const lines: string[] = [`Agents that connect over ACP on this machine (PATH ${JSON.stringify(report.path)}, madarch's own folder ${report.agentsFolder}, checked ${report.at}):`];
  for (const finding of report.findings) {
    lines.push('');
    lines.push(`${finding.status === 'connected' ? '✓' : finding.status === 'failed' ? '✗' : '–'} ${finding.label}${finding.status === 'connected' ? ' — connected' : finding.status === 'failed' ? ' — failed' : ' — not installed'}`);
    lines.push(`  ${finding.detail}`);
    lines.push(`  Authorization: ${AUTH_WORDS[finding.auth.state]} — ${finding.auth.detail}`);
    if (finding.install !== undefined) lines.push(`  Install: ${finding.install.command}`);
    // The evidence for the claim, so a reader can check it rather than trust it.
    lines.push(`  Evidence: ${finding.evidence}`);
  }
  lines.push('');
  lines.push('The probe sent no prompt: it stopped at the initialize handshake. It installed nothing.');
  return lines.join('\n');
}

/** A byte count as a reader reads it. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}
