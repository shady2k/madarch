import { basename, join } from 'node:path';
import { CLUSTER_USER, clusterEndpoint, clusterPaths, withInstructionFileLock } from '../adapters/postgres-cluster.js';
import { listenForGraphChanges, type ChangeListener } from '../graph/change-notifications.js';
import { INSTRUCTION_WATCH_APPLICATION, projectConstitution, type Constitution } from '../graph/constitution.js';
import { entityPageAddress, productWikiBase } from '../knowledge/addresses.js';
import { MAINTAINED_CLOSE, MAINTAINED_OPEN } from './draft.js';
import { updateAgentInstructionFile } from './lifecycle.js';
import { ensureAgentInstructionImport, readProductLocation, type ProductLocation } from './manifest.js';

const OPEN = '<!-- product:graph-constitution -->';
const CLOSE = '<!-- /product:graph-constitution -->';
type ConstitutionOwner = Parameters<typeof projectConstitution>[0];

function graphMarkdown(value: string): string {
  // Graph text must never be able to impersonate a file ownership marker.
  return [OPEN, CLOSE, MAINTAINED_OPEN, MAINTAINED_CLOSE]
    .reduce((text, marker) => text.replaceAll(marker, '&lt;' + marker.slice(1)), value).trim();
}

function render(constitution: Constitution, wikiBase: string): string {
  const address = wikiBase + entityPageAddress(constitution.kind, constitution.uid);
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
function agentsText(text: string, constitution: Constitution | undefined, wikiBase: string): string {
  const start = text.indexOf(OPEN);
  const end = text.indexOf(CLOSE);
  const block = constitution === undefined ? '' : `\n${OPEN}\n\n${render(constitution, wikiBase)}\n\n${CLOSE}\n`;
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

async function writeInstructions(folder: string, databasePath: string, report: (line: string) => void, projection: () => Promise<Constitution | undefined>, wikiOrigin = ''): Promise<void> {
  const agents = join(folder, 'AGENTS.md');
  try {
    await withInstructionFileLock(databasePath, async () => {
      const constitution = await projection();
      const wikiBase = wikiOrigin + productWikiBase(basename(folder));
      updateAgentInstructionFile(agents, text => agentsText(text, constitution, wikiBase));
      if (constitution !== undefined) {
        updateAgentInstructionFile(join(folder, 'CLAUDE.md'), ensureAgentInstructionImport);
      }
    });
  } catch (error) {
    report(`${agents}:1: could not refresh agent instructions: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function refreshAgentInstructions(owner: ConstitutionOwner, product: ProductLocation, databasePath: string, report: (line: string) => void, wikiOrigin?: string): Promise<void> {
  await writeInstructions(product.folder, databasePath, report, () => projectConstitution(owner, product), wikiOrigin);
}

export async function clearAgentInstructions(folder: string, databasePath: string, report: (line: string) => void): Promise<void> {
  await writeInstructions(folder, databasePath, report, () => Promise.resolve(undefined));
}

/** Catches graph publications from other processes and reconciles updates missed while the daemon was down. */
export async function watchAgentInstructions(owner: ConstitutionOwner, folder: string, databasePath: string, includesKind: (kind: string) => boolean, report: (line: string) => void, wikiOrigin?: string): Promise<ChangeListener> {
  const endpoint = clusterEndpoint(clusterPaths(databasePath).socketDir);
  let running: Promise<void> | undefined;
  let pending = false;
  const refresh = (): Promise<void> => {
    pending = true;
    running ??= Promise.resolve().then(async () => {
      while (pending) {
        pending = false;
        const product = readProductLocation(folder);
        if (product.ok) await refreshAgentInstructions(owner, product.product, databasePath, report, wikiOrigin);
      }
    }).finally(() => { running = undefined; });
    return running;
  };
  const listener = await listenForGraphChanges(
    { ...endpoint, user: CLUSTER_USER, database: 'madarch', application_name: INSTRUCTION_WATCH_APPLICATION },
    () => { void refresh(); },
    {
      onListening: refresh,
      includesKind,
      onError: error => report(`${folder}:1: could not watch graph changes for agent instructions: ${error.message}`),
    },
  );
  return { close: async () => { await listener.close(); await running; } };
}
