import { createHash } from 'node:crypto';
/**
 * The imports plugin (decision 0035, items 3, 8, 15 and 24; task madarch-o0eq.6): it reads the TypeScript and JavaScript
 * files the graph holds and states which file imports which — `code.imports` between two files of the repository — and
 * which package a file names — `code.imports-package` from the file to the package entity it creates. An edge repeats,
 * told apart by the line and column of the import, and carries the specifier as written, the form of the import and the
 * imported names.
 *
 * The files and their content are the graph's, which the host answers: the plugin reads no repository and walks no
 * folder (items 9 and 15). The parser is `@babel/parser` 7.29.13, the one the db-schema plugin already pins
 * (madarch-mwhd.3: no regular expression over source text, and it recovers from a file that is not valid as a whole), and
 * a specifier is resolved by the TypeScript compiler's API over the graph's file list and the tsconfig nearest the
 * importing file (`./resolve.js`), the package.json of a folder included. A relative specifier that names no file is
 * reported as a problem at the import's place. It never produces a dangling edge (0039 item 1). A file the parser refuses, or whose content the graph does
 * not hold, is a problem with its place in the unit's answer; the other files are still read, and the host records the
 * problems beside the values.
 */
import { codePointOrder, definePlugin, fileInOutputScope, graphFileBlobs, planFileOutput, type EdgeResult, type Evidence, type ExtractContext, type GraphVertex, type Unit, type UnitResult, type VertexResult } from 'madarch-plugin-sdk';
import contract from './contract.json';
import { readRepository } from './read.js';
import { sourceExtensionOf } from './resolve.js';

/** The edge kinds the plugin states, and the kind of package entity it creates. */
const IMPORT_KIND = 'code.imports';
const PACKAGE_IMPORT_KIND = 'code.imports-package';
const PACKAGE_KIND = 'code.package';

/** The most file reads in flight: the host answers one request at a time, and a burst of them costs the fill nothing. */
const READ_CONCURRENCY = 8;

interface Inputs {
  readonly keys?: readonly { path: string }[];
  readonly paths?: readonly string[];
  readonly edgeOutputs?: readonly { kind: string }[];
  readonly companionSelection?: string;
  readonly vertexSelection?: string;
  readonly incompleteFiles?: boolean;
}
const packageKey = (key: { ecosystem: string; name: string }): string => JSON.stringify([key.ecosystem, key.name]);
const FILE_PARTITION_BYTES = 512 * 1024;

function locationOf(file: GraphVertex): { repository: string; path: string } {
  return { repository: String(file.keyEdges?.['code.file-repository']?.key['name'] ?? ''), path: String(file.key['path'] ?? '') };
}

function isConfiguration(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return (name.startsWith('tsconfig') && name.endsWith('.json')) || name === 'package.json';
}

async function planOutput(unit: Unit, context: ExtractContext, cursor?: string) {
  const { paths } = (unit.inputs ?? {}) as Inputs;
  const files = (await context.graph.files('**/*')).filter(file => {
    const { path } = locationOf(file);
    return sourceExtensionOf(path) !== undefined && fileInOutputScope(path, paths);
  });
  return await planFileOutput(files, context.graph, FILE_PARTITION_BYTES, cursor);
}

/** The place an import was read at, as the edge's discriminator: the same place is one reading, never two. */
function placeOf(record: { readonly line: number; readonly column: number }): string {
  return `${String(record.line)}:${String(record.column)}`;
}

/** The value an edge carries, in one shape for both edge kinds and for an unresolved import. */
function valuesOf(record: { readonly line: number; readonly column: number; readonly specifier: string; readonly form: string; readonly names?: readonly string[]; readonly typeOnly?: boolean }): Record<string, unknown> {
  return {
    place: placeOf(record),
    specifier: record.specifier,
    form: record.form,
    ...(record.names === undefined ? {} : { names: [...record.names] }),
    ...(record.typeOnly === true ? { type_only: true } : {}),
  };
}

async function extract(unit: Unit, context: ExtractContext): Promise<UnitResult> {
  const inputs = (unit.inputs ?? {}) as Inputs;
  const packageOutput = unit.kind === PACKAGE_KIND;
  const selectedPackage = inputs.companionSelection ?? inputs.vertexSelection;
  const selectedPaths = inputs.keys === undefined ? undefined : new Set(inputs.keys.map(key => key.path));
  const enabled = (kind: string): boolean => inputs.edgeOutputs === undefined || inputs.edgeOutputs.some(edge => edge.kind === kind);
  const graphFiles = selectedPaths === undefined ? await context.graph.files('**/*') : [
    ...(await context.graph.files('**/*', [...selectedPaths])).filter(file => selectedPaths.has(locationOf(file).path)),
    ...(await context.graph.files('**/package.json')).filter(file => isConfiguration(locationOf(file).path)),
    ...(await context.graph.files('**/tsconfig*.json')).filter(file => isConfiguration(locationOf(file).path)),
  ];
  const byRepository = new Map<string, Map<string, GraphVertex>>();
  for (const file of graphFiles) {
    const { repository, path } = locationOf(file);
    const known = byRepository.get(repository) ?? new Map<string, GraphVertex>();
    known.set(path, file);
    byRepository.set(repository, known);
  }
  const edges: EdgeResult[] = [];
  const packages = new Map<string, VertexResult>();
  const problems: NonNullable<UnitResult['problems']>[number][] = [];
  let unread = false;
  // The files are sorted by repository and path before parsing. A package keeps the first place that names it.
  for (const repository of [...byRepository.keys()].sort(codePointOrder)) {
    const known = byRepository.get(repository)!;
    const paths = [...known.keys()].sort(codePointOrder);
    const sources = paths.filter(path => sourceExtensionOf(path) !== undefined
      && (selectedPaths === undefined || selectedPaths.has(path)) && fileInOutputScope(path, inputs.paths));
    if (sources.length === 0) continue;
    const files = [...new Set([...sources, ...paths.filter(isConfiguration)])].map(path => known.get(path)!);
    const texts = new Map<string, string>();
    const blobs = new Map<string, string>();
    const fileBlobs = await graphFileBlobs(context.graph, files);
    let next = 0;
    let finished = 0;
    context.progress(0, files.length, `reading imports in ${repository}`);
    await Promise.all(Array.from({ length: Math.min(READ_CONCURRENCY, files.length) }, async () => {
      while (next < files.length) {
        context.signal.throwIfAborted();
        const index = next++;
        const { path } = locationOf(files[index]!);
        const blob = fileBlobs[index];
        try {
          if (!blob) throw new Error('the graph states no blob');
          const read = await context.read({ repository, blob });
          if (read.binary) throw new Error('the source is binary');
          texts.set(path, read.text);
          blobs.set(path, blob);
        } catch (error) {
          context.signal.throwIfAborted();
          unread = true;
          problems.push({ repository, path, line: 1, message: `could not read imports: ${error instanceof Error ? error.message : String(error)}` });
        }
        finished += 1;
        if (finished % 64 === 0 || finished === files.length) context.progress(finished, files.length, `reading imports in ${repository}`);
      }
    }));
    const findFiles = async (candidates: readonly string[]): Promise<readonly string[]> => {
      const found: string[] = [];
      for (let offset = 0; offset < candidates.length; offset += 256) {
        context.signal.throwIfAborted();
        const batch = await context.graph.files('**/*', candidates.slice(offset, offset + 256));
        for (const file of batch) {
          const location = locationOf(file);
          if (location.repository !== repository) continue;
          found.push(location.path);
          known.set(location.path, file);
        }
      }
      return found;
    };
    // The config a `tsconfig.json` extends may stand under any name, so it is not among the files read up front: the
    // compiler names it, and its text comes from the graph by its pinned blob.
    const readTexts = async (wanted: readonly string[]): Promise<ReadonlyMap<string, string>> => {
      const found = new Map<string, string>();
      for (let offset = 0; offset < wanted.length; offset += 256) {
        context.signal.throwIfAborted();
        const batch = wanted.slice(offset, offset + 256);
        const vertices = (await context.graph.files('**/*', batch)).filter(file => locationOf(file).repository === repository);
        const fileBlobs = await graphFileBlobs(context.graph, vertices);
        for (const [index, file] of vertices.entries()) {
          const { path } = locationOf(file);
          const blob = fileBlobs[index];
          try {
            if (!blob) throw new Error('the graph states no blob');
            const text = await context.read({ repository, blob });
            if (text.binary) throw new Error('the config is binary');
            known.set(path, file);
            texts.set(path, text.text);
            blobs.set(path, blob);
            found.set(path, text.text);
          } catch (error) {
            context.signal.throwIfAborted();
            unread = true;
            problems.push({ repository, path, line: 1, message: `could not read the config it extends: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
      }
      return found;
    };
    const read = await readRepository({ repository, files: paths, texts, blobs, readTexts, ...(selectedPaths === undefined ? {} : { findFiles }) }, (done, total) => {
      context.signal.throwIfAborted();
      if (done % 64 === 0 || done === total) context.progress(done, total, `parsing and resolving imports in ${repository}`);
    }, packageOutput ? 'packages' : 'edges');
    for (const { path, line, column, message, target } of read.problems) {
      if (target === undefined) unread = true;
      problems.push({ repository, path, line, ...(column > 0 ? { column } : {}), message });
    }
    const wantedPackages = read.packages.filter(({ key }) =>
      !packages.has(packageKey(key)) && (selectedPackage === undefined || selectedPackage === `${PACKAGE_KIND}:${key.ecosystem}/${key.name}`));
    const wantedEdges = read.records.filter(record => record.to.kind === 'file'
      ? selectedPackage === undefined && enabled(IMPORT_KIND)
      : enabled(PACKAGE_IMPORT_KIND) && (selectedPackage === undefined || selectedPackage === `${PACKAGE_KIND}:node/${record.to.name}`));
    const evidencePlaces = new Map<string, number>();
    for (const { evidence } of wantedPackages) evidencePlaces.set(evidence.path, evidence.lineStart);
    for (const record of wantedEdges) if (!evidencePlaces.has(record.from)) evidencePlaces.set(record.from, record.line);
    const evidenceSources = [...evidencePlaces];
    const digests = new Map<string, string>();
    for (let offset = 0; offset < evidenceSources.length; offset += 128) {
      const batch = evidenceSources.slice(offset, offset + 128);
      await Promise.all(batch.map(async ([path, line]) => {
        context.signal.throwIfAborted();
        const digest = createHash('sha256').update(texts.get(path)!).digest('hex');
        if (await context.graph.value<string | null>('code.blob', { digest }, 'digest') === digest) digests.set(path, digest);
        else {
          unread = true;
          problems.push({ repository, path, line, message: 'the immutable disk evidence blob is missing' });
        }
      }));
      context.progress(Math.min(offset + batch.length, evidenceSources.length), evidenceSources.length, `checking import evidence in ${repository}`);
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    const refOf = (vertex: GraphVertex): { kind: string; key: GraphVertex['key']; keyEdges?: GraphVertex['keyEdges'] } => ({
      kind: vertex.kind,
      key: vertex.key,
      ...(vertex.keyEdges === undefined ? {} : { keyEdges: vertex.keyEdges }),
    });
    const evidenceOf = (path: string, lineStart: number, lineEnd: number): Evidence | undefined => {
      const digest = digests.get(path);
      const sourceVertex = known.get(path);
      return digest === undefined ? undefined : {
        target: { kind: 'code.blob', key: { digest } },
        ...(sourceVertex === undefined ? {} : { source: refOf(sourceVertex) }),
        digest, path, lineStart, lineEnd,
      };
    };
    for (const { key, evidence: place } of wantedPackages) {
      const evidence = evidenceOf(place.path, place.lineStart, place.lineEnd);
      if (evidence !== undefined) packages.set(packageKey(key), { kind: PACKAGE_KIND, key, evidence });
    }
    for (const [index, record] of wantedEdges.entries()) {
      if (index % 256 === 0) {
        context.signal.throwIfAborted();
        context.progress(index, wantedEdges.length, `building import facts in ${repository}`);
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      const evidence = evidenceOf(record.from, record.line, record.lineEnd);
      if (evidence === undefined) continue;
      const from = known.get(record.from)!;
      const edge = record.to.kind === 'file'
        ? { kind: IMPORT_KIND, from, to: known.get(record.to.path)! }
        : { kind: PACKAGE_IMPORT_KIND, from, to: { kind: PACKAGE_KIND, key: { ecosystem: 'node', name: record.to.name } } };
      edges.push({ ...edge, discriminator: placeOf(record), values: valuesOf(record), evidence });
    }
  }
  const partial = unread || inputs.incompleteFiles || inputs.paths !== undefined || selectedPackage !== undefined;
  problems.sort((a, b) => codePointOrder(a.repository ?? '', b.repository ?? '')
    || codePointOrder(a.path, b.path) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
  return { vertices: [...packages.values()], edges, problems,
    end: partial ? { state: 'partial', cause: 'the read covers only part of the import inventory' } : { state: 'complete' } };
}

await definePlugin({
  name: 'imports',
  version: '1.0.0',
  // The graph's file vertices and their content, and no repository: the files producer alone reads the source.
  graph: true,
  contract: contract.outputs as never,
  extract,
  planOutput,
});
