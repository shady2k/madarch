import { join } from 'node:path';
import { CLUSTER_USER, clusterEndpoint, clusterPaths } from '../adapters/postgres-cluster.js';
import { listenForGraphChanges, type ChangeListener } from '../graph/change-notifications.js';
import { projectConstitution, type Constitution } from '../graph/constitution.js';
import { entityPageAddress } from '../knowledge/addresses.js';
import { MAINTAINED_CLOSE, MAINTAINED_OPEN } from './draft.js';
import { updateAgentInstructionFile } from './lifecycle.js';
import { readProduct } from './manifest.js';

const OPEN = '<!-- product:graph-constitution -->';
const CLOSE = '<!-- /product:graph-constitution -->';
const IMPORT = '@AGENTS.md';
type ConstitutionOwner = Parameters<typeof projectConstitution>[0];

function graphMarkdown(value: string): string {
  // Graph text must never be able to impersonate a file ownership marker.
  return [OPEN, CLOSE, MAINTAINED_OPEN, MAINTAINED_CLOSE]
    .reduce((text, marker) => text.replaceAll(marker, '&lt;' + marker.slice(1)), value).trim();
}

function render(constitution: Constitution): string {
  const address = entityPageAddress(constitution.kind, constitution.uid);
  const rules = constitution.rules.map(rule => [
    `### ${graphMarkdown(rule.name).replaceAll('\n', ' ').replaceAll('\r', ' ')}`,
    `<!-- Graph entity ${rule.kind} ${rule.uid} -->`,
    graphMarkdown(rule.text),
    ...rule.details.map(graphMarkdown),
  ].join('\n\n'));
  return [
    '## Constitution from the product graph',
    `Generated from the product graph. Edit the [constitution](${address}) and its linked rules in the graph. The rules below are in precedence order.`,
    graphMarkdown(constitution.body),
    ...rules,
  ].filter(Boolean).join('\n\n');
}

/** Replaces only the graph-owned section, inside the draft's maintained section when present. */
function agentsText(text: string, constitution: Constitution | undefined): string {
  const start = text.indexOf(OPEN);
  const end = text.indexOf(CLOSE);
  const block = constitution === undefined ? '' : `\n${OPEN}\n\n${render(constitution)}\n\n${CLOSE}\n`;
  if (start !== -1 || end !== -1) {
    if (start === -1 || end < start || text.lastIndexOf(OPEN) !== start || text.lastIndexOf(CLOSE) !== end) {
      throw new Error('the generated constitution markers must form one complete section');
    }
    const before = start > 0 && text[start - 1] === '\n' ? start - 1 : start;
    const after = end + CLOSE.length;
    return text.slice(0, before) + (start === 0 ? block.slice(1) : block) + text.slice(text[after] === '\n' ? after + 1 : after);
  }
  if (block === '') return text;
  const maintainedEnd = text.indexOf(MAINTAINED_CLOSE);
  if (text.indexOf(MAINTAINED_OPEN) !== -1 && maintainedEnd > text.indexOf(MAINTAINED_OPEN)) {
    return text.slice(0, maintainedEnd) + block + text.slice(maintainedEnd);
  }
  return text === '' ? block.slice(1) : text + block;
}

export async function refreshAgentInstructions(owner: ConstitutionOwner, folder: string, productName: string, report: (line: string) => void): Promise<void> {
  const agents = join(folder, 'AGENTS.md');
  try {
    await projectConstitution(owner, productName, constitution => {
      updateAgentInstructionFile(agents, text => agentsText(text, constitution));
      if (constitution !== undefined) {
        updateAgentInstructionFile(join(folder, 'CLAUDE.md'), text => {
          if (text.split('\n').some(line => line.trim() === IMPORT)) return text;
          return text === '' ? `${IMPORT}\n` : `${text}${text.endsWith('\n') ? '\n' : '\n\n'}${IMPORT}\n`;
        });
      }
    });
  } catch (error) {
    report(`${agents}:1: could not refresh agent instructions: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Catches graph publications from other processes and reconciles updates missed while the daemon was down. */
export async function watchAgentInstructions(owner: ConstitutionOwner, folder: string, databasePath: string, includesKind: (kind: string) => boolean, report: (line: string) => void): Promise<ChangeListener> {
  const endpoint = clusterEndpoint(clusterPaths(databasePath).socketDir);
  let running: Promise<void> | undefined;
  let pending = false;
  const refresh = (): Promise<void> => {
    pending = true;
    running ??= Promise.resolve().then(async () => {
      while (pending) {
        pending = false;
        const product = readProduct(folder);
        if (product.ok) await refreshAgentInstructions(owner, folder, product.product.name, report);
      }
    }).finally(() => { running = undefined; });
    return running;
  };
  const listener = await listenForGraphChanges(
    { ...endpoint, user: CLUSTER_USER, database: 'madarch', application_name: 'madarch-agent-instructions' },
    () => { void refresh(); },
    {
      onListening: refresh,
      includesKind,
      onError: error => report(`${folder}:1: could not watch graph changes for agent instructions: ${error.message}`),
    },
  );
  return { close: async () => { await listener.close(); await running; } };
}
