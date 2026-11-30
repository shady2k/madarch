/**
 * An agent offer's state in a person's words (the prepare page and the settings page): whether its adapter is installed
 * where, and whether its authorization is configured on this machine. One sentence names what is missing, so an agent that
 * cannot run is still shown, with the reason beside it.
 */
import type { TFunction } from 'i18next';
import type { AgentOffer } from './command.js';

/** What the agent offers on this machine, in a person's words. */
export function agentNote(t: TFunction, agent: AgentOffer): string {
  if (!agent.installed) {
    if (agent.install?.kind === 'npm') return t('knowledge.writer.notInstalled', { package: agent.install.package, version: agent.install.version, size: agent.install.size, folder: agent.install.folder });
    if (agent.install?.kind === 'bundled') return t('knowledge.writer.notInstalledBundled', { program: agent.install.program });
    return t('knowledge.writer.installUnknown', { agent: agent.label });
  }
  if (agent.version === null) return t('knowledge.writer.installedUnknownVersion', { where: agent.where ?? '—' });
  return t('knowledge.writer.installedAt', { where: agent.where ?? '—', version: agent.version });
}

/** Whether choosing this agent can start a run: its adapter is installed and its authorization is not known to be missing. */
export function agentUsable(agent: AgentOffer): boolean {
  return agent.installed && agent.auth !== 'missing';
}

/**
 * The signal behind an agent's authorization state, in the words the page shows beside it: the sign-in file, environment
 * variable or helper that answered for `configured` and `missing`, and the safe sentence the check itself gives for
 * `unknown` — the settings file it could not read, or the client whose store madarch does not know. It is a label and a
 * path at most, never the value of a key or the content of a file, and it is the same sentence the probe prints.
 */
export function agentAuthSignal(agent: AgentOffer): string | null {
  if (agent.auth === 'unknown') return agent.authDetail === '' ? null : agent.authDetail;
  if (agent.authSource === '' || agent.authSource === 'none' || agent.authSource === 'unknown') return null;
  return agent.authSource;
}

