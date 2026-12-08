/**
 * A start-over plan removes agent pages, unanswered agent questions and rebuildable
 * stores. People's answers, questions and corrections stay in their repository.
 * Validate the complete plan again before applying it: an answer added after the
 * preview is never deleted using that old preview.
 */
import { withSpanSync } from '../obs/trace.js';
import { copyFileSync, lstatSync, mkdirSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { renderCorrection, renderQuestion } from '../loop/entities.js';
import { graphQuestions, graphCorrections, type LoopGraph } from '../loop/graph.js';
import { semanticBinding } from './semantic-bindings.js';
import { graphKnowledgePages } from './index/index.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { byCodePoint } from '../model/order.js';

export interface ResetPlan {
  /** Store folders and files that would be removed, absolute. */
  store: string[];
  /** Pages the writer produced, relative to the product repository. */
  agentPages: string[];
  /** Pages in the writer's places that a person wrote, kept. */
  keptPages: string[];
  /** Unanswered questions explicitly produced by the agent, removed on start over. */
  unansweredQuestions: string[];
  /** Answered question files, retained regardless of producer. */
  keptAnswers: string[];
}

interface Prepared {
  product: string;
  graph: LoopGraph;
  manifest: KindsManifest;
  storeFolder: string;
  storeRoot?: string;
  files: Map<string, string>;
  edits: Map<string, string>;
  preview: string;
}
// Human text is not part of the transport: only the server holding this plan can apply it.
const prepared = new WeakMap<ResetPlan, Prepared>();
const failure = (file: string, message: string, line = 1): Error => new Error(`${resolve(file)}:${line}: ${message}`);

function present(path: string): boolean {
  try { lstatSync(path); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw failure(path, `cannot inspect the path: ${(error as Error).message}`);
  }
}

/** Whether the real place of a path stands inside a folder: a link out of it is not inside. */
function realInside(folder: string, path: string): boolean {
  try {
    const root = realpathSync(folder);
    const real = realpathSync(path);
    return real === root || real.startsWith(`${root}${sep}`);
  } catch { return false; }
}

function contained(root: string, path: string): void {
  if (!realInside(root, path)) throw failure(path, `the path is a link to a place outside the product ${resolve(root)}, or cannot be resolved; nothing was removed`);
}

function fingerprint(root: string, path: string): string {
  contained(root, path);
  try {
    const stat = lstatSync(path, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch (error) { throw failure(path, `the file cannot be inspected: ${(error as Error).message}`); }
}

/** What a reset would remove and keep; nothing is changed. Unsafe input refuses the whole plan. */
export async function planReset(productFolder: string, storeFolder: string, graph: LoopGraph, manifest: KindsManifest, storeRoot?: string): Promise<ResetPlan> {
  productFolder = resolve(productFolder); storeFolder = resolve(storeFolder);
  if (storeRoot !== undefined && !storeFolder.startsWith(`${resolve(storeRoot)}${sep}`)) throw failure(storeFolder, `not inside the knowledge root ${resolve(storeRoot)}: nothing was removed`);
  if (present(storeFolder) && storeRoot !== undefined && !realInside(storeRoot, storeFolder)) throw failure(storeFolder, `not inside the knowledge root ${resolve(storeRoot)}: nothing was removed`);
  const store = ['graph', 'read', 'last-fill.json', 'pages-language.json', 'pause.json', 'fill-active.json', 'changed-pages.json'].map((name) => join(storeFolder, name)).filter(present);
  for (const path of store) if (!realInside(storeFolder, path)) throw failure(path, 'the store path leaves its folder or cannot be resolved: nothing was removed');
  const plan: ResetPlan = { store, agentPages: [], keptPages: [], unansweredQuestions: [], keptAnswers: [] };
  const files = new Map<string, string>(); const edits = new Map<string, string>(); const removed = new Set<string>();
  const { pages, findings } = await graphKnowledgePages(graph, manifest);
  if (findings.length) throw failure(productFolder, findings.map((finding) => `${finding.file}:${finding.line}: ${finding.message}`).join('\n'));
  // Every page opinion the graph holds is a page of the product: the kinds that can hold one are the kinds that declare a
  // body, which is how the page reader found them. The engine names no kind (madarch-64o5.109: the product's Markdown
  // page kinds are gone, and a product that declares one still resets it).
  for (const page of pages) {
    const relative = page.file;
    const path = join(productFolder, relative);
    files.set(relative, fingerprint(productFolder, path));
    if (page.producer === 'agent') {
      plan.agentPages.push(relative); removed.add(page.id);
    } else plan.keptPages.push(relative);
  }
  const questions = await graphQuestions(graph, manifest);
  const corrections = await graphCorrections(graph, manifest);
  for (const item of [...questions, ...corrections]) {
    const relative = item.file;
    const path = join(productFolder, relative);
    files.set(relative, fingerprint(productFolder, path));
    const question = questions.includes(item as typeof questions[number]);
    if (question) {
      if (item.status === 'answered') plan.keptAnswers.push(relative);
      else if (item.status === 'open' && (item as unknown as { producer?: string }).producer === 'agent') plan.unansweredQuestions.push(relative);
    }
    const remaining = item.resolvedBy.filter((id) => !removed.has(id));
    if (remaining.length !== item.resolvedBy.length) {
      const updated = { ...item, resolvedBy: remaining, resolvedAt: remaining.length === 0 ? null : item.resolvedAt };
      edits.set(relative, question
        ? renderQuestion(updated as typeof questions[number], { kind: semanticBinding(manifest, 'question').kind, id: item.id })
        : renderCorrection({ ...updated, status: 'open' } as typeof corrections[number], { kind: semanticBinding(manifest, 'correction').kind, id: item.id }));
    }
  }
  for (const paths of [plan.agentPages, plan.keptPages, plan.unansweredQuestions, plan.keptAnswers]) paths.sort(byCodePoint);
  prepared.set(plan, { graph, manifest, product: productFolder, storeFolder, storeRoot, files, edits, preview: JSON.stringify(plan) });
  return plan;
}

/**
 * The pages of a rewrite kept aside until their fill is admitted (ALX-3181): a copy of every page the plan removes,
 * standing beside the store rather than in the product, so the product shows nothing while the fill is asked.
 */
export interface KeptPages {
  /** The folder the copies stand in, absolute. */
  readonly folder: string;
  /** The pages kept, relative to the product repository. */
  readonly pages: readonly string[];
}

/** Where the pages of a rewrite wait for their fill: beside the store, never in the product the reader reads. */
export function keptPagesFolder(storeFolder: string): string {
  return join(resolve(storeFolder), 'rewrite-pages');
}

/**
 * Copies every page a plan removes into `folder` before the removal (ALX-3181): «rewrite the pages» keeps them until a
 * fill is admitted to write the pages again, and a fill that does not start puts the missing pages back from this copy.
 * A page the plan refuses — one that left the product, say — refuses here too, before anything is removed.
 */
export function keepAgentPages(productFolder: string, plan: ResetPlan, folder: string): KeptPages {
  const root = resolve(productFolder);
  withSpanSync('reset.keep', { 'file.path': folder, 'reset.files': plan.agentPages.length }, () => {
    // A folder an interrupted rewrite left behind belongs to nobody: the pages it held were never removed from the product.
    rmSync(folder, { recursive: true, force: true });
    for (const relative of plan.agentPages) {
      const path = join(root, relative);
      contained(root, path);
      const copy = join(folder, relative);
      try {
        mkdirSync(dirname(copy), { recursive: true });
        copyFileSync(path, copy);
      } catch (error) {
        throw failure(path, `the page cannot be kept before the rewrite: ${(error as Error).message}`);
      }
    }
  });
  return { folder: resolve(folder), pages: [...plan.agentPages] };
}

/**
 * Puts back the pages of a kept copy that are gone, and writes nothing over a page that still stands: a page a person
 * wrote while the reset ran is that person's, and a page put back reads byte for byte as it did.
 */
export function restoreAgentPages(productFolder: string, kept: KeptPages): void {
  const root = resolve(productFolder);
  withSpanSync('reset.restore', { 'file.path': kept.folder, 'reset.files': kept.pages.length }, () => {
    for (const relative of kept.pages) {
      const path = join(root, relative);
      if (present(path)) continue;
      const folder = dirname(path);
      try { mkdirSync(folder, { recursive: true }); }
      catch (error) { throw failure(folder, `the folder a kept page belongs in could not be made: ${(error as Error).message}`); }
      // The folder stands again, so its real place can be read: a page is never written through a link out of the product.
      contained(root, folder);
      try { copyFileSync(join(kept.folder, relative), path); }
      catch (error) { throw failure(path, `the page could not be put back: ${(error as Error).message}`); }
    }
  });
}

/** Drops the kept copy once the pages are back or a fill is writing them again: a copy nobody waits for is clutter. */
export function forgetAgentPages(kept: KeptPages): void {
  withSpanSync('reset.forget', { 'file.path': kept.folder, 'reset.files': kept.pages.length }, () => {
    rmSync(kept.folder, { recursive: true, force: true });
  });
}

/** Validate all inputs before any write/removal. A newer human answer requires a new preview. */
export async function applyReset(productFolder: string, plan: ResetPlan, options: { keepQuestions?: boolean; keepStore?: boolean; resetStore?: () => Promise<void> } = {}): Promise<void> {
  const original = prepared.get(plan);
  if (original === undefined || original.product !== resolve(productFolder) || original.preview !== JSON.stringify(plan)) throw failure(productFolder, 'reset plan is not a validated local plan; request a new preview: nothing was removed');
  const fresh = await planReset(productFolder, original.storeFolder, original.graph, original.manifest, original.storeRoot);
  const current = prepared.get(fresh)!;
  if (JSON.stringify(fresh) !== original.preview || original.files.size !== current.files.size) throw failure(productFolder, 'the reset inputs changed since the preview; request a new preview: nothing was removed');
  for (const [relative, source] of original.files) if (current.files.get(relative) !== source) throw failure(join(productFolder, relative), 'the file changed since the preview; request a new preview: nothing was removed');
  // All validation is complete. The owner resets database contents without unlinking a live cluster.
  await options.resetStore?.();
  // The owner call yields: a person may have edited a file or replaced a store path meanwhile.
  for (const [relative, source] of original.files) {
    if (fingerprint(productFolder, join(productFolder, relative)) !== source) throw failure(join(productFolder, relative), 'the file changed during reset; nothing was removed from the product');
  }
  for (const path of plan.store) if (present(path) && !realInside(original.storeFolder, path)) throw failure(path, 'the store path leaves its folder: nothing was removed from the product');
  // A write failure is explicit and happens before deletion.
withSpanSync('reset.write', { 'file.path': productFolder, 'reset.files': original.edits.size }, () => {
  for (const [relative, source] of original.edits) {
    if (!options.keepQuestions && plan.unansweredQuestions.includes(relative)) continue;
    const path = join(productFolder, relative);
    try { writeFileSync(path, source, 'utf8'); }
    catch (error) { throw failure(path, `resolution metadata could not be updated: ${(error as Error).message}`); }
  }
  });
  const paths = [...(options.keepStore ? [] : plan.store.filter((path) => options.resetStore === undefined || path !== join(original.storeFolder, 'graph'))), ...plan.agentPages.map((relative) => join(productFolder, relative)), ...(options.keepQuestions ? [] : plan.unansweredQuestions.map((relative) => join(productFolder, relative)))];
withSpanSync('reset.remove', { 'file.path': productFolder, 'reset.files': paths.length }, () => {
  for (const path of paths) {
    try { rmSync(path, { recursive: plan.store.includes(path), force: true }); }
    catch (error) { throw failure(path, `could not be removed: ${(error as Error).message}`); }
  }
  });
  try { rmdirSync(join(productFolder, 'docs', 'domains')); }
  catch { /* A person's page remains, or the folder is gone. */ }
}
