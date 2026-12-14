/**
 * The fill's product configuration read (decision 0027): `fill.stages.<id>`
 * in the product's own configuration file enables, disables and limits a
 * stage of the fill.
 *
 * The file is the product's manifest, `workspace.yaml` (decision 0021): it
 * is the product's configuration file madarch's own code reads, it is
 * versioned in the product's git the way decision 0027 asks, and a field
 * the manifest's reader does not know is ignored, so a product declaring
 * `fill.stages` still opens in a madarch older than the fill. The kinds
 * registry at `docs/kinds.yaml` is deliberately not the place: it is the
 * skill set's document contract, and its stage list names the wiki's
 * lifecycle stages, which decision 0027 keeps apart from the fill's
 * processing stages.
 *
 * The manifest's own parser (`parseManifest`) reads the file, so the two
 * readers can never disagree about what the manifest says. Every refusal
 * names the full path of the file, the 1-based line and the field's path
 * from the top (`fill.stages.inventory`).
 *
 * This reader judges the file and the shape of `fill.stages`: a manifest
 * that is no mapping, a `fill` section that is no mapping, a `fill.stages`
 * that is no mapping, and a key that is no stage id are refused here. The
 * entries themselves are read as the file wrote them and judged by the
 * registry (`src/fill/registry.ts`), which is the only holder of the stages
 * and of their `configSchema`: an entry for a stage this madarch does not
 * hold is therefore never judged, and a product's configuration written for
 * a later madarch still opens, the manifest's own rule for a field it does
 * not know.
 */
import { lineOf, parseManifest } from '../manifest.js';
import { PRODUCT_REPOSITORY_FORM } from '../../fill/facts.js';
import { STAGE_ID_PATTERN } from '../../fill/stage.js';
import { extname, join } from 'node:path';
import { MANIFEST_FILE } from '../manifest.js';
import { KINDS_FILE, KINDS_FOLDER, readKindsFrom } from './kinds.js';
import type { FirstFillRead } from './workflows.js';
import { WORKFLOWS_FILE } from './paths.js';
import { PLUGINS_LOCK_FILE, parsePluginLock } from '../../plugin/lock.js';
import { createGitSnapshotSource } from '../../plugin/repository-snapshot.js';
import { headCommitOf } from '../fill-updates.js';
import { snapshotFiles, workingTreeFiles, type ProductFileRead } from '../../plugin/product-files.js';


/** One problem found in the product's fill configuration, named where it stands. */
export interface FillConfigError {
  /** The full path of the manifest the problem stands in. */
  file: string;
  /** 1-based line in that file. */
  line: number;
  /** The field's path from the file's top, like `fill.stages.inventory`. */
  path: string;
  message: string;
}

/** What reading the product's fill configuration gave. */
export type FillStageConfigurationRead =
  | {
    ok: true;
    /** The full path of the manifest read, named by every refusal a stage's own configuration raises. */
    file: string;
    /** Each stage the product configures, by stage id, exactly as the manifest wrote it; the registry judges it. */
    stages: Record<string, unknown>;
    /** The 1-based line each `fill.stages.<id>` stands on, by stage id, so a later refusal names its line. */
    lines: Record<string, number>;
  }
  | { ok: false; errors: FillConfigError[] };

/** A refusal of the whole configuration, at the file's own line. */
const refused = (file: string, line: number, path: string, message: string): { ok: false; errors: FillConfigError[] } =>
  ({ ok: false, errors: [{ file, line, path, message }] });

/** How one parsed value stands in a refusal: as YAML would read it back. */
function shown(value: unknown): string {
  return value === undefined ? 'nothing' : JSON.stringify(value);
}

/**
 * Reads the product's fill configuration, fresh, from the product folder.
 * A folder holding no manifest, and a manifest naming no `fill` section,
 * read as a product that configures no stage: every stage keeps its own
 * defaults. A manifest that does not read refuses the configuration whole —
 * the manifest's own refusal, at its own line — since the same file standing
 * damaged cannot be half trusted for the fill.
 */

/**
 * Reads the fill configuration from a manifest's text, as the pinned tree of the fill's product repository holds it:
 * the fill reads the file it stores, never the working tree beside it (madarch-hsqs stage C). `text` undefined is a
 * product holding no manifest, which configures no stage.
 */
export function parseFillStageConfiguration(text: string | undefined, file: string): FillStageConfigurationRead {
  if (text === undefined) return { ok: true, file, stages: {}, lines: {} };
  const parsed = parseManifest(text, file);
  if (!parsed.ok) return refused(file, parsed.line, '', parsed.message);
  const value = parsed.value as unknown;

  // The manifest's own rule, read the same way `readProduct` reads it: the
  // file is a mapping of fields, and a `fill` or a `fill.stages` written but
  // left empty configures nothing.
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return refused(file, 1, '', `the manifest ${file} holds ${shown(value)}: a manifest is a mapping of fields, and this is not one`);
  }
  const fields = value as Record<string, unknown>;
  const fill = fields['fill'];
  if (fill === undefined || fill === null) return { ok: true, file, stages: {}, lines: {} };
  if (typeof fill !== 'object' || Array.isArray(fill)) {
    return refused(file, lineOf(fields, 'fill'), 'fill', `fill is a mapping of the fill's own keys, not ${shown(fill)}`);
  }
  const fillMap = fill as Record<string, unknown>;
  const stages = fillMap['stages'];
  if (stages === undefined || stages === null) return { ok: true, file, stages: {}, lines: {} };
  if (typeof stages !== 'object' || Array.isArray(stages)) {
    return refused(file, lineOf(fillMap, 'stages'), 'fill.stages', `fill.stages is a mapping of stage ids to their configuration, not ${shown(stages)}`);
  }

  const stagesMap = stages as Record<string, unknown>;
  const errors: FillConfigError[] = [];
  // Null-prototype maps: a stage id may be a word the language gives every
  // object (`constructor`, `toString`), and a reader indexing these must find
  // what the file wrote and nothing it inherited.
  const read: Record<string, unknown> = Object.create(null);
  const lines: Record<string, number> = Object.create(null);
  for (const id of Object.keys(stagesMap)) {
    if (!STAGE_ID_PATTERN.test(id)) {
      errors.push({
        file,
        line: lineOf(stagesMap, id),
        path: `fill.stages.${id}`,
        message: `"${id}" is not a stage id: a stage id starts with a letter and carries letters, digits, ".", "_" or "-"`,
      });
      continue;
    }
    read[id] = stagesMap[id];
    lines[id] = lineOf(stagesMap, id);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, file, stages: read, lines };
}

/** A declared producer is runnable only when the effective workflow enables its execution stage. */
export function assertPluginTurnsEnabled(producers: readonly string[], workflow: FirstFillRead, configuration: FillStageConfigurationRead): void {
  if (producers.length === 0) return;
  if (!workflow.ok) throw new Error(`${workflow.refusal.file}:${workflow.refusal.line}: ${workflow.refusal.message}`);
  if (!configuration.ok) throw new Error(configuration.errors.map((error) => `${error.file}:${error.line}: ${error.message}`).join('\n'));
  if (!workflow.stages.includes('plugin-turns')) throw new Error(`${workflow.file}:${workflow.line}: selected producer ${producers.join(', ')} cannot run: first-fill omits plugin-turns; enable its producer stage`);
  const stage = configuration.stages['plugin-turns'];
  if (stage !== null && typeof stage === 'object' && !Array.isArray(stage) && (stage as Record<string, unknown>)['enabled'] === false) throw new Error(`${configuration.file}:${configuration.lines['plugin-turns'] ?? 1}: selected producer ${producers.join(', ')} cannot run: plugin-turns is disabled; enable its producer stage`);
}

/** The declarative files of the pinned product snapshot, read once for its fill. */
export async function readFillManifests(snapshot: Parameters<typeof snapshotFiles>[0], folder: string) {
  const files = await snapshotFiles(snapshot);
  await files.ensure([MANIFEST_FILE, KINDS_FILE, 'madarch/kinds.yaml', ...files.filesBelow(KINDS_FOLDER), ...files.filesBelow('templates').filter((path) => ['.yaml', '.yml'].includes(extname(path))), WORKFLOWS_FILE, PLUGINS_LOCK_FILE, ...files.paths().filter((path) => path.endsWith('/contract.json') || path.endsWith('/plugin.json'))]);
  return fillManifestsFrom(files, folder);
}

export function workingFillManifests(folder: string) {
  return fillManifestsFrom(workingTreeFiles(folder), folder);
}

function fillManifestsFrom(files: Parameters<typeof readKindsFrom>[0], folder: string) {
  return { files, kindsRead: readKindsFrom(files, folder), lockRead: readFillLock(files) };
}

function readFillLock(files: ProductFileRead) {
  return parsePluginLock(files.has(PLUGINS_LOCK_FILE) ? files.text(PLUGINS_LOCK_FILE) : undefined);
}

/** Read all of the inputs to a fill from one product revision. */
export async function committedFillManifests(folder: string, commit = headCommitOf(folder)?.commit) {
  if (commit === undefined) return undefined;
  const id = 'catalogue-checkout';
  const source = createGitSnapshotSource([{ id, root: folder, form: PRODUCT_REPOSITORY_FORM, commit }]);
  return { ...await readFillManifests(await source.open(id), folder), commit };
}

/** The current committed catalogue and lock used to interpret stored observations. */
export async function committedApplicabilitySnapshot(folder: string) {
  const snapshot = await committedFillManifests(folder);
  if (snapshot === undefined) return undefined;
  const { kindsRead, lockRead } = snapshot;
  if (!kindsRead.present || kindsRead.manifest.findings.length > 0) return undefined;
  return {
    manifest: kindsRead.manifest,
    locks: new Map(lockRead.ok ? lockRead.entries.map(entry => [entry.id, entry] as const) : []),
  };
}

/** The stage configuration declared by the pinned product manifest. */
export function fillStageConfigurationFrom(files: ProductFileRead, folder: string): FillStageConfigurationRead {
  return parseFillStageConfiguration(files.has(MANIFEST_FILE) ? files.text(MANIFEST_FILE) : undefined, join(folder, MANIFEST_FILE));
}
