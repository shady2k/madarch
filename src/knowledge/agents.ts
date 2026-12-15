/**
 * The agents the knowledge wiki can let write the product pages (decision
 * 0029; madarch-m38l.3): what each offers the reader before the press, the
 * adapter's install on the reader's yes (the existing flow of
 * `src/fill/acp-install.ts`), and the production factory that starts the
 * chosen agent as an ACP unit agent.
 *
 * Four agents are offered: Claude Code, Codex, OpenCode and omp (Pi is not: see
 * its catalogue entry). The first two are the ones the owner's
 * subscription terms allow through ACP adapters. Nothing here runs an agent:
 * `makeUnitAgent` is called only when a fill with an agent chosen has read the
 * code.
 */
import { withSpanSync, withSpan } from '../obs/trace.js';
import path from 'node:path';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { ACP_ADAPTERS, acpAdapterBinFolder, acpAgentFolder, acpAuthState, acpInstallOffer, acpLaunchArgsOf, acpLaunchOf, type AcpAdapterCatalogueEntry } from '../fill/acp-probe.js';
import { installAcpAdapter } from '../fill/acp-install.js';
import { resolveExecutable } from '../fill/acp.js';
import { DEFAULT_STAGE_LIMITS } from '../fill/stage.js';
import { homeFromEnv, scratchBase, type DraftEnv } from '../product/home.js';
import { DEFAULT_UNIT_BOUNDS, MAX_DOMAINS } from '../knowledge/units.js';
import { DEFAULT_EDITORIAL_REQUESTS_PER_PAGE } from '../knowledge/editorial.js';
import { connectAcpAgent, FILL_ACP_INTEGRATION_REVISION } from '../fill/acp.js';
import { choicesOf, type AgentChoices, type AgentPreferences } from '../fill/acp-choices.js';
import { mkdtemp, rm } from 'node:fs/promises';
import type { UnitAgent } from '../knowledge/units.js';
import type { Journal } from '../knowledge/journal.js';
import type { AgentOffer, WriterBounds } from './model.js';
import type { PluginAgentOptions } from '../plugin/agent.js';

/** The ids of the agents the wiki offers. */
export const WRITER_AGENTS: readonly string[] = ['claude-code', 'codex', 'opencode', 'omp', 'prime-agent'];

/** The bound stated to the reader in plain words, from the numbers the writer enforces. */
export const WRITER_BOUNDS: WriterBounds = {
  turns: DEFAULT_STAGE_LIMITS.maxTurns,
  minutes: Math.round(DEFAULT_STAGE_LIMITS.maxDurationMs / 60_000),
  toolCalls: DEFAULT_UNIT_BOUNDS.maxCalls,
  writeAttempts: DEFAULT_UNIT_BOUNDS.maxWriteAttempts,
  maxDomains: MAX_DOMAINS,
  editorialRequestsPerPage: DEFAULT_EDITORIAL_REQUESTS_PER_PAGE,
};

export function adapterOf(id: string): AcpAdapterCatalogueEntry | undefined {
  return WRITER_AGENTS.includes(id) ? ACP_ADAPTERS.find((entry) => entry.id === id) : undefined;
}

/** The PATH an agent is started with: madarch's own adapter folder first. */
function searchPathOf(entry: AcpAdapterCatalogueEntry, env: DraftEnv): string {
  return `${acpAdapterBinFolder(acpAgentFolder(entry, env, homeFromEnv(env)))}${path.delimiter}${env.PATH ?? process.env.PATH ?? ''}`;
}

function launchOf(entry: AcpAdapterCatalogueEntry, env: DraftEnv): AcpAdapterCatalogueEntry['launches'][number] | undefined {
  const searchPath = searchPathOf(entry, env);
  return entry.launches.find((candidate) => resolveExecutable(candidate.binary, searchPath) !== undefined);
}

/** The version of an npm adapter madarch installed, read from the package it wrote; null when it cannot be read. */
function installedVersionOf(entry: AcpAdapterCatalogueEntry, env: DraftEnv, home: string): string | null {
  if (entry.install.kind !== 'npm') return null;
  const packageName = entry.install.package;
  try {
    const kept = JSON.parse(withSpanSync('fs.read', { 'file.path': path.join(acpAgentFolder(entry, env, home), 'node_modules', packageName, 'package.json') }, (span) => {
      const held = readFileSync(path.join(acpAgentFolder(entry, env, home), 'node_modules', packageName, 'package.json'), 'utf8');
      span.setAttribute('file.bytes', Buffer.byteLength(held));
      return held;
    })) as { version?: unknown };
    return typeof kept.version === 'string' && kept.version !== '' ? kept.version : null;
  } catch {
    return null;
  }
}

/** What the reader sees of each agent: whether its adapter is here, where and at what version, whether its authorization is configured, and what an install fetches. */
export function offers(env: DraftEnv): AgentOffer[] {
  const home = homeFromEnv(env);
  return WRITER_AGENTS.map((id) => {
    const entry = adapterOf(id)!;
    const launch = launchOf(entry, env);
    let installed = launch !== undefined;
    if (installed && entry.machineLaunch !== undefined) {
      try { acpLaunchArgsOf(entry, env, process.cwd(), { PATH: searchPathOf(entry, env) }); } catch { installed = false; }
    }
    // The same check the probe asks, of the same host home and the same environment the adapter is started with: an
    // adapter that is here but whose authorization is missing is shown, with what is missing beside it.
    const auth = acpAuthState(entry, { home, env });
    const offer = acpInstallOffer(entry, env, home);
    return {
      id: entry.id,
      label: entry.label,
      installed,
      auth: auth.state,
      authSource: auth.source,
      authDetail: auth.detail,
      where: installed && launch !== undefined ? resolveExecutable(launch.binary, searchPathOf(entry, env)) ?? null : null,
      version: installed ? installedVersionOf(entry, env, home) : null,
      install: installed || offer === undefined ? null : entry.install.kind === 'npm'
        ? { kind: 'npm' as const, package: entry.install.package, version: entry.install.version, size: `${Math.round((entry.install.installedBytes ?? entry.install.unpackedBytes) / 1_000_000)} MB`, folder: acpAgentFolder(entry, env, home) }
        : { kind: 'bundled' as const, program: entry.install.program, note: entry.install.note },
    };
  });
}

/** Installs the adapter of one agent on the reader's yes; the answer is the install's own, refused or failed in words. */
export async function installAdapter(id: string, env: DraftEnv): Promise<{ ok: true } | { ok: false; message: string }> {
  const entry = adapterOf(id);
  if (entry === undefined) return { ok: false, message: `src/knowledge/agents.ts: madarch offers ${WRITER_AGENTS.join(' and ')}; ${JSON.stringify(id)} is none of them` };
  const result = await installAcpAdapter(entry, { env });
  return result.outcome === 'installed' ? { ok: true } : { ok: false, message: result.message };
}



/** The product's host settings, shared by the page and the pressed fill. */
export function readAgentSettings(file: string): Record<string, unknown> {
  let text: string;
  try { text = withSpanSync('fs.read', { 'file.path': file }, (span) => {
    const held = readFileSync(file, 'utf8');
    span.setAttribute('file.bytes', Buffer.byteLength(held));
    return held;
  }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`${file}:1: the product settings cannot be read: ${(error as Error).message}`);
  }
  let body: unknown;
  try { body = JSON.parse(text); } catch (error) { throw new Error(`${file}:1: the product settings are not JSON: ${(error as Error).message}`); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error(`${file}:1: the product settings are a JSON object with agent, roles and the writer's bounds`);
  return body as Record<string, unknown>;
}

/** Reads the writing-role choice used by plugin fills, including the settings saved by earlier releases. */
export function savedWritingAgent(storeFolder: string): ({ readonly agent: string } & AgentPreferences) | undefined {
  const file = path.join(storeFolder, 'writer.json');
  const body = readAgentSettings(file);
  const roles = body['roles'];
  const role = roles !== null && typeof roles === 'object' && !Array.isArray(roles) ? (roles as Record<string, unknown>)['writing'] : undefined;
  const selected = body['agent'] === undefined ? role : body;
  if (selected === undefined) return undefined;
  if (selected === null || typeof selected !== 'object' || Array.isArray(selected)) throw new Error(`${file}:1: writing is not an agent/model choice`);
  const pair = selected as Record<string, unknown>;
  if (typeof pair['agent'] !== 'string') throw new Error(`${file}:1: writing has no agent id`);
  for (const key of ['model', 'reasoning']) if (pair[key] !== undefined && typeof pair[key] !== 'string') throw new Error(`${file}:1: writing.${key} is not a string`);
  // One wording for one refusal: the press (`pluginAgentOptions`) and the fill's own end message say "unknown agent",
  // and `test/knowledge-agents-offers.test.ts` and `test/fill-run-recovery.test.ts` hold those words.
  if (adapterOf(pair['agent']) === undefined) throw new Error(`${file}:1: unknown agent ${JSON.stringify(pair['agent'])} in writing: madarch offers ${WRITER_AGENTS.join(', ')}`);
  return { agent: pair['agent'], ...(typeof pair['model'] === 'string' ? { model: pair['model'] } : {}), ...(typeof pair['reasoning'] === 'string' ? { reasoning: pair['reasoning'] } : {}) };
}

/** Resolves the saved writing agent to the adapter options for a fill. */
export function configuredPluginAgent(storeFolder: string, env: DraftEnv): PluginAgentOptions | undefined {
  const pair = savedWritingAgent(storeFolder);
  if (pair === undefined) return undefined;
  const { agent, ...preferences } = pair;
  return pluginAgentOptions(agent, env, path.join(storeFolder, 'agent-runs'), preferences);
}

function launchRevision(entry: AcpAdapterCatalogueEntry, command: string): string | undefined {
  if (entry.install.kind !== 'npm') return undefined;
  try {
    const executable = realpathSync(command);
    for (let folder = path.dirname(executable); folder !== path.dirname(folder); folder = path.dirname(folder)) {
      let text: string;
      try {
        const file = path.join(folder, 'package.json');
        text = withSpanSync('fs.read', { 'file.path': file }, () => readFileSync(file, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        return undefined;
      }
      const pkg = JSON.parse(text) as { name?: string; version?: string };
      if (pkg.name === entry.install.package && typeof pkg.version === 'string' && pkg.version !== '') {
        return `${pkg.name}@${pkg.version}+${FILL_ACP_INTEGRATION_REVISION}`;
      }
    }
  } catch {
    // An external launcher without a known package cannot promise repeatable execution.
  }
  return undefined;
}

function resolvedLaunch(entry: AcpAdapterCatalogueEntry, env: DraftEnv) {
  const launch = launchOf(entry, env);
  const command = launch === undefined ? undefined : resolveExecutable(launch.binary, searchPathOf(entry, env));
  return launch === undefined || command === undefined ? undefined : { command, args: launch.args, fillProfile: launch.fillProfile, revision: launchRevision(entry, command) };
}

export function fillAdapterRevision(id: string, env: DraftEnv): string | undefined {
  const entry = adapterOf(id);
  return entry === undefined ? undefined : resolvedLaunch(entry, env)?.revision;
}

/** Resolves the selected adapter for one pressed fill; constructing options starts no process. */
export function pluginAgentOptions(id: string, env: DraftEnv, workFolder: string, preferences: AgentPreferences = {}, repositories: Readonly<Record<string, string>> = {}): PluginAgentOptions {
  const entry = adapterOf(id);
  if (entry === undefined) throw new Error(`src/knowledge/agents.ts:1: ${import.meta.dir}/agents.ts: unknown agent ${JSON.stringify(id)}`);
  const launch = resolvedLaunch(entry, env);
  if (launch === undefined) throw new Error(`src/knowledge/agents.ts:1: ${import.meta.dir}/agents.ts: ${entry.label} has no installed ACP adapter; install it in the wiki's agent settings before filling`);
  withSpanSync('fs.mkdir', { 'file.path': workFolder }, () => mkdirSync(workFolder, { recursive: true }));
  const prepared = acpLaunchOf(entry, env, workFolder, { ...process.env, ...env, PATH: searchPathOf(entry, env) }, launch.args);
  return {
    adapter: {
      id, command: launch.command, args: prepared.args,
      ...(entry.usageAccounting === undefined ? {} : { usageAccounting: entry.usageAccounting }),
      fillProfile: launch.fillProfile ?? null,
      fillAccess: {
        environment: [...(entry.apiKeyEnvs ?? []), ...(entry.confinedAuth?.environment ?? []),
          ...(entry.machineLaunch === undefined ? [] : Object.keys(prepared.env))],
        homePaths: [...(entry.login.kind === 'files' ? entry.login.paths : []), ...(entry.confinedAuth?.homePaths ?? [])],
      },
    },
    adapterRevision: launch.revision,
    environment: prepared.env,
    cwd: workFolder, repositories, preferences,
    connect: connectAcpAgent,
  };
}

/** The production factory: the one graph has no writer stage yet, so no ACP unit agent is started. */
export function makeUnitAgent(_id: string, _env: DraftEnv, _progress?: (line: string) => void, _preferences?: AgentPreferences, _journal?: Journal): (UnitAgent & { close(): Promise<void> }) | { error: string } {
  return { error: 'src/knowledge/agents.ts: the one graph has no writer stage yet: no ACP unit agent is started' };
}

/** How long an agent may take to start and open one session when it is asked what it offers. */
const QUERY_TIMEOUT_MS = 60_000;

/**
 * Asks the agent, over ACP, which models and reasoning levels it offers: it starts, opens one session in an empty scratch
 * folder with no tools and no prompt (nothing is sent to the model), reads what `session/new` reports and stops. The
 * answer is the agent's, never a list madarch holds.
 */
export async function queryAgentChoices(id: string, env: DraftEnv): Promise<{ ok: true; choices: AgentChoices } | { ok: false; message: string }> {
  const entry = adapterOf(id);
  if (entry === undefined) return { ok: false, message: `src/knowledge/agents.ts: madarch offers ${WRITER_AGENTS.join(' and ')}; ${JSON.stringify(id)} is none of them` };
  const launch = launchOf(entry, env);
  if (launch === undefined) return { ok: false, message: `the ${entry.label} adapter is not installed: none of ${entry.launches.map((l) => l.binary).join(', ')} is on the PATH or in ${acpAgentFolder(entry, env, homeFromEnv(env))}` };
  // The folder the agent is asked in is made where the run can still write (ALX-3957): a temporary folder the task that
  // started the daemon named can be gone by the time the page asks, and a folder that cannot be made is a sentence here.
  let scratch: string;
  try {
    scratch = await mkdtemp(path.join(scratchBase(env), 'madarch-choices-'));
  } catch (error) {
    return { ok: false, message: `madarch could not make the scratch folder the ${entry.label} adapter is asked in: ${error instanceof Error ? error.message : String(error)}` };
  }
  let connection: Awaited<ReturnType<typeof connectAcpAgent>> | undefined;
  try {
    const queryLaunch = acpLaunchOf(entry, env, scratch, { PATH: searchPathOf(entry, env) }, launch.args);
    connection = await connectAcpAgent({ id: entry.id, command: launch.binary, args: queryLaunch.args }, { cwd: scratch, env: queryLaunch.env, exactEnv: entry.machineLaunch !== undefined, timeoutMs: QUERY_TIMEOUT_MS, sessionTimeoutMs: QUERY_TIMEOUT_MS });
    await connection.initialize();
    const session = await connection.newSession({ cwd: scratch });
    return { ok: true, choices: choicesOf(session) };
  } catch (error) {
    return { ok: false, message: `${entry.label} could not tell its models: ${error instanceof Error ? error.message : String(error)}` };
  } finally {
    await connection?.close().catch(() => undefined);
    await withSpan('fs.remove', { 'file.path': scratch }, async () => await rm(scratch, { recursive: true, force: true }));
  }
}
