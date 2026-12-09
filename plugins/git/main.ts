import type { ExtractContext, Unit, UnitResult, VertexResult, EdgeResult } from 'madarch-plugin-sdk';
import { pathExclusion, readRepositoryHistory, shallowGapOf, historyHashes, type HistoryCommit, type RepositoryAt } from './reader.js';
import { gitBytes } from './git-bytes.js';

type EdgeOutput = { readonly kind: string; readonly from: string; readonly to: string };
type FileIdentity = EdgeResult['from'];
export type CommitWalk = readonly [repository: string, hash: string, position: number];
export type FilePeriodEdge = readonly [repository: string, path: string, kind: 'code.file-added-in' | 'code.file-removed-in', hash: string];
export type CommitPartitionData = { readonly walks: readonly CommitWalk[]; readonly periods: readonly FilePeriodEdge[] };
type Period = { added_at: string | null; added_in: string | null; removed_at: string | null; removed_in: string | null };
const emptyPeriod: Period = { added_at: null, added_in: null, removed_at: null, removed_in: null };

/** Files actually present at the pin, even when the graph's disk facts are incomplete. */
async function pinnedFiles(pin: RepositoryAt, paths: ReadonlySet<string> | undefined): Promise<ReadonlySet<string>> {
  const files = new Set<string>();
  if (paths?.size === 0) return files;
  const tree = await gitBytes(pin.root, ['--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree', pin.commit, '--', ...(paths ?? [])]);
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  for (let start = 0, end = tree.indexOf(0); end !== -1; start = end + 1, end = tree.indexOf(0, start)) {
    const tab = tree.indexOf(9, start);
    if (tab === -1 || tab >= end || !tree.subarray(start, tab).toString('ascii').includes(' blob ')) continue;
    try {
      files.add(utf8.decode(tree.subarray(tab + 1, end)));
    } catch {
      // The history reader reports non-UTF-8 paths. They cannot match any published file identity.
    }
  }
  return files;
}

function projectFields(values: NonNullable<VertexResult['values']>, fields: ReadonlySet<string>): NonNullable<VertexResult['values']> {
  return Object.fromEntries(Object.entries(values).filter(([field]) => fields.has(field)));
}

/** The git plugin reads disk identities, then interprets history from pinned repository objects. */
export async function extract(unit: Unit, context: ExtractContext, recordWalk?: (repository: string, commits: readonly HistoryCommit[]) => void): Promise<UnitResult> {
  const inputs = unit.inputs as {
    repositories: readonly RepositoryAt[];
    keys?: readonly { hash?: string; path?: string }[];
    partitionData?: CommitPartitionData;
    partitionRetired?: true;
    edgeOutputs: readonly EdgeOutput[];
    exclude?: readonly string[];
    contract: { vertices: readonly { kind: string; fields: readonly { name: string }[] }[] };
  };
  if (!Array.isArray(inputs?.repositories)) throw new Error('git needs pinned repository inputs');
  const output = inputs.contract.vertices.find(vertex => vertex.kind === unit.kind);
  if (output === undefined) throw new Error(`no selected output contract for ${unit.kind}`);
  const fields = new Set(output.fields.map(field => field.name));
  const requested = (kind: string, from: string, to: string): boolean =>
    inputs.edgeOutputs.some(edge => edge.kind === kind && edge.from === from && edge.to === to);
  const fileUnit = unit.kind === 'code.file';
  const commitUnit = unit.kind === 'code.commit';
  const authorUnit = unit.kind === 'code.author';
  const authored = requested('code.authored', 'code.author', 'code.commit');
  const historyEdge = requested('code.history', 'code.repository', 'code.commit');
  const asIs = requested('code.as-is', 'code.repository', 'code.commit');
  const parent = requested('code.parent', 'code.commit', 'code.commit');
  const touchedEdge = !authorUnit && requested('code.touched', 'code.commit', 'code.file');
  const renamed = !authorUnit && requested('code.renamed-from', 'code.file', 'code.file');
  const added = !authorUnit && requested('code.file-added-in', 'code.file', 'code.commit');
  const removed = !authorUnit && requested('code.file-removed-in', 'code.file', 'code.commit');
  if (commitUnit && inputs.partitionRetired === true) return { end: { state: 'complete' } };
  const plannedPeriods = commitUnit ? inputs.partitionData?.periods : undefined;
  const readsPeriods = plannedPeriods === undefined && (added || removed);
  const needsPeriods = readsPeriods || (fileUnit && (fields.has('added_at') || fields.has('removed_at')));
  const needsFiles = fileUnit || readsPeriods;
  const needsChanges = fileUnit && (fields.has('commit_count') || fields.has('last_change'));
  const selectedHashes = commitUnit && inputs.keys !== undefined
    ? new Set(inputs.keys.flatMap(key => key.hash === undefined ? [] : [key.hash])) : undefined;
  const selectedPaths = fileUnit && inputs.keys !== undefined
    ? new Set(inputs.keys.flatMap(key => key.path === undefined ? [] : [key.path])) : undefined;
  const plannedWalks = new Map<string, Map<string, number>>();
  for (const [repository, hash, walk] of inputs.partitionData?.walks ?? []) {
    if (!selectedHashes?.has(hash)) continue;
    const entries = plannedWalks.get(repository) ?? new Map();
    entries.set(hash, walk);
    plannedWalks.set(repository, entries);
  }
  const excluded = pathExclusion(inputs.exclude ?? []);
  const vertices: VertexResult[] = [], edges: EdgeResult[] = [], problems: string[] = [];
  const pins = new Set(inputs.repositories.map(pin => pin.commit));
  const selectedCommits = new Set<string>();
  const authors = new Set<string>();
  const seenFiles = new Map<string, Set<string>>();
  const filesByRepository = new Map<string, Set<string>>();
  if (needsFiles) {
    const files = await context.graph.files('**/*', selectedPaths === undefined ? undefined : [...selectedPaths]);
    for (const file of files) {
      if (selectedPaths !== undefined && !selectedPaths.has(String(file.key['path']))) continue;
      const name = file.keyEdges?.['code.file-repository']?.key['name'];
      if (typeof name !== 'string') continue;
      const tree = filesByRepository.get(name) ?? new Set<string>();
      tree.add(String(file.key['path']));
      filesByRepository.set(name, tree);
    }
  }
  for (const pin of inputs.repositories) {
    context.signal.throwIfAborted();
    const repository = { kind: 'code.repository', key: { name: pin.repository } };
    const evidence = { target: { kind: 'code.commit', key: { hash: pin.commit } }, commit: pin.commit };
    // The repository URL is a declared read even when the output only names the pin.
    await context.graph.value('code.repository', repository.key, 'url');
    if (unit.kind === 'code.repository') {
      const gap = await shallowGapOf(pin);
      vertices.push({ ...repository, values: projectFields({ history_shallow: gap !== null }, fields), evidence });
      // The pin this fill read the repository at: the fact a reader of the product's source resolves, whether or not this
      // fill planned the history (madarch-64o5.100).
      if (asIs) edges.push({ kind: 'code.as-is', from: repository, to: { kind: 'code.commit', key: { hash: pin.commit } }, evidence });
      context.progress(vertices.length, undefined, pin.repository);
      continue;
    }

    const report = async (done: number, phase: string): Promise<void> => {
      context.signal.throwIfAborted();
      context.progress(done, undefined, `${pin.repository}: ${phase}`);
      await new Promise<void>(resolve => setImmediate(resolve));
    };
    let walks: ReadonlyMap<string, number> | undefined;
    if (selectedHashes !== undefined) {
      walks = inputs.partitionData === undefined
        ? new Map((await historyHashes(pin)).flatMap((hash, walk) => selectedHashes.has(hash) ? [[hash, walk] as const] : []))
        : plannedWalks.get(pin.repository) ?? new Map();
    }
    const history = await readRepositoryHistory(pin, {
      touched: !authorUnit,
      counts: commitUnit && touchedEdge,
      ancestry: needsPeriods,
      ...(!needsPeriods && walks !== undefined ? { hashes: [...walks.keys()] } : {}),
      ...(selectedPaths === undefined ? {} : { paths: selectedPaths }),
      progress: report,
    });
    if (commitUnit) recordWalk?.(pin.repository, history.commits);
    const parentSupport = new Set<string>();
    const tree = filesByRepository.get(pin.repository) ?? new Set<string>();
    const paths = seenFiles.get(pin.repository) ?? new Set<string>();
    if (needsFiles) seenFiles.set(pin.repository, paths);
    const periods = new Map<string, Period>();
    if (needsPeriods) {
      const present = await pinnedFiles(pin, selectedPaths);
      const byHash = new Map(history.commits.map(held => [held.hash, held]));
      const boundaries = new Set(history.shallowBoundaries);
      const sidePeriods = new Map<string, Period>();
      // Replay in ancestry order, so a backdated commit still follows its parent. A shallow boundary has no readable
      // parent and contributes no additions. Merge changes are the diff against the merge's first parent.
      for (const [index, hash] of history.ancestryOrder.entries()) {
        if (index % 256 === 0) await report(index, 'replaying file history');
        const held = byHash.get(hash);
        if (held === undefined) continue;
        const onFirstParent = history.firstParent.has(hash);
        const at = new Date(held.commitDate).toISOString();
        for (const [changeIndex, change] of held.touched.entries()) {
          if (changeIndex > 0 && changeIndex % 8192 === 0) await report(index, 'replaying file history');
          if (onFirstParent) applyPeriod(periods, held.hash, at, change, boundaries.has(hash));
          // The full history supplies periods only for paths that are absent from the pinned tree.
          applyPeriod(sidePeriods, held.hash, at, change, boundaries.has(hash), present);
        }
      }
      for (const [path, period] of sidePeriods) {
        const held = periods.get(path);
        if (held === undefined || held.removed_at === null) periods.set(path, period);
      }
      const tip = byHash.get(pin.commit);
      const tipDate = tip === undefined ? null : new Date(tip.commitDate).toISOString();
      for (const [path, period] of periods) {
        if (!present.has(path) && period.removed_at === null) periods.set(path, { ...period, removed_in: pin.commit, removed_at: tipDate });
      }
    }

    const changes = new Map<string, { commit_count: number; last_change: string }>();
    if (needsChanges) {
      // Each exact path contributes once per commit, including merges. A rename does not transfer its old path's count.
      for (const [index, held] of history.commits.entries()) {
        if (index % 256 === 0) await report(index, 'counting file changes');
        const date = new Date(held.commitDate).toISOString();
        const seen = new Set<string>();
        for (const [changeIndex, { path }] of held.touched.entries()) {
          if (changeIndex > 0 && changeIndex % 8192 === 0) await report(index, 'counting file changes');
          if (seen.has(path) || excluded(path) || (selectedPaths !== undefined && !selectedPaths.has(path))) continue;
          seen.add(path);
          const facts = changes.get(path);
          changes.set(path, { commit_count: (facts?.commit_count ?? 0) + 1, last_change: facts === undefined || date > facts.last_change ? date : facts.last_change });
        }
      }
    }

    const fileRef = (path: string): FileIdentity => ({ kind: 'code.file', key: { path }, keyEdges: { 'code.file-repository': repository } });
    const fileIdentity = (path: string): void => {
      if (paths.has(path) || excluded(path) || (selectedPaths !== undefined && !selectedPaths.has(path))) return;
      paths.add(path);
      const file = fileRef(path);
      const period = periods.get(path) ?? emptyPeriod;
      const pathEvidence = { ...evidence, path };
      if (added && period.added_in !== null) edges.push({ kind: 'code.file-added-in', from: file, to: { kind: 'code.commit', key: { hash: period.added_in } }, evidence: pathEvidence });
      if (removed && period.removed_in !== null) edges.push({ kind: 'code.file-removed-in', from: file, to: { kind: 'code.commit', key: { hash: period.removed_in } }, evidence: pathEvidence });
      if (!fileUnit) return;
      const facts = changes.get(path);
      vertices.push({ ...file, values: projectFields({
        commit_count: facts?.commit_count ?? 0, last_change: facts?.last_change ?? null, added_at: period.added_at, removed_at: period.removed_at,
      }, fields), evidence: pathEvidence });
    };
    for (const [repo, path, kind, hash] of plannedPeriods ?? []) {
      if (repo !== pin.repository || !selectedHashes?.has(hash)) continue;
      edges.push({ kind, from: fileRef(path), to: { kind: 'code.commit', key: { hash } }, evidence: { ...evidence, path } });
    }
    let diskFiles = 0;
    for (const path of tree) {
      if (++diskFiles % 2048 === 0) await report(diskFiles, 'publishing disk file facts');
      fileIdentity(path);
    }

    if (commitUnit || authorUnit || authored || historyEdge || asIs || parent || touchedEdge || renamed || needsFiles) {
      for (const [walk, held] of history.commits.entries()) {
        if (walk % 256 === 0) await report(walk, 'collecting requested output');
        if (walks !== undefined && !walks.has(held.hash)) continue;
        const commit = { kind: 'code.commit', key: { hash: held.hash } };
        if (commitUnit) {
          selectedCommits.add(held.hash);
          vertices.push({ ...commit, values: commitValues(held, fields), evidence });
        }
        if (authorUnit || authored) {
          const author = { kind: 'code.author', key: { name: held.authorName, email: held.authorEmail } };
          const identity = `${held.authorName}\0${held.authorEmail}`;
          if (authorUnit && !authors.has(identity)) { vertices.push({ ...author, evidence }); authors.add(identity); }
          if (authored) edges.push({ kind: 'code.authored', from: author, to: commit, evidence });
        }
        if (historyEdge) edges.push({ kind: 'code.history', from: repository, to: commit, values: { walk: walks?.get(held.hash) ?? walk }, evidence });
        if (asIs && held.hash === pin.commit) edges.push({ kind: 'code.as-is', from: repository, to: commit, evidence });
        if (parent) held.parents.forEach((hash, position) => {
          if (walks !== undefined && !walks.has(hash)) parentSupport.add(hash);
          edges.push({ kind: 'code.parent', from: commit, to: { kind: 'code.commit', key: { hash } }, values: { position }, evidence });
        });
        if (!needsFiles && !touchedEdge && !renamed) continue;
        for (const [index, change] of held.touched.entries()) {
          if (index > 0 && index % 8192 === 0) await report(walk, 'collecting requested output');
          if (excluded(change.path)) continue;
          const previous = change.previousPath;
          const keptPrevious = previous !== undefined && !excluded(previous);
          if (needsFiles) {
            fileIdentity(change.path);
            if (keptPrevious) fileIdentity(previous);
          }
          if (!touchedEdge && !(renamed && keptPrevious)) continue;
          const file = fileRef(change.path);
          if (touchedEdge) edges.push({ kind: 'code.touched', from: commit, to: file, values: { change: change.change, added: change.added, removed: change.removed }, evidence: { target: commit, commit: held.hash, path: change.path } });
          if (renamed && keptPrevious) edges.push({ kind: 'code.renamed-from', from: file, to: fileRef(previous), discriminator: held.hash, evidence });
        }
      }
    }
    if (parentSupport.size > 0) {
      const support = await readRepositoryHistory(pin, { hashes: [...parentSupport].sort(), touched: false, ancestry: false });
      for (const held of support.commits) {
        selectedCommits.add(held.hash);
        vertices.push({ kind: 'code.commit', key: { hash: held.hash }, values: commitValues(held, fields), evidence });
      }
      for (const gap of support.gaps) if (gap.reason !== 'shallow-history') problems.push(`${pin.repository}: ${gap.what}: ${gap.reason}`);
    }
    for (const gap of history.gaps) problems.push(`${pin.repository}: ${gap.what}: ${gap.reason}`);
    context.progress(history.commits.length, undefined, pin.repository);
  }
  const evidenceCommits = [...pins].filter(hash => !selectedCommits.has(hash)).map(hash => ({ kind: 'code.commit', key: { hash } }));
  return {
    vertices: [...evidenceCommits, ...vertices],
    edges,
    end: problems.some(problem => !problem.endsWith('shallow-history')) ? { state: 'partial', cause: problems.join('\n') } : { state: 'complete' },
  };
}

function applyPeriod(periods: Map<string, Period>, hash: string, at: string, change: HistoryCommit['touched'][number], boundary: boolean, tree?: ReadonlySet<string>): void {
  const remove = (path: string): void => {
    if (!tree?.has(path)) periods.set(path, { ...(periods.get(path) ?? emptyPeriod), removed_at: at, removed_in: hash });
  };
  if ((change.change === 'added' || change.change === 'renamed') && !boundary && !tree?.has(change.path)) {
    periods.set(change.path, { added_at: at, added_in: hash, removed_at: null, removed_in: null });
  } else if (change.change === 'deleted') remove(change.path);
  if (change.change === 'renamed' && change.previousPath !== undefined) remove(change.previousPath);
}

function commitValues(held: HistoryCommit, fields: ReadonlySet<string>): NonNullable<VertexResult['values']> {
  const values: Record<string, string | number> = {};
  if (fields.has('algorithm')) values['algorithm'] = held.hash.length === 64 ? 'sha256' : 'sha1';
  if (fields.has('subject')) values['subject'] = held.subject;
  for (const [date, dateField, offsetField] of [
    [held.authorDate, 'author_date', 'author_offset_min'], [held.commitDate, 'commit_date', 'commit_offset_min'],
  ] as const) {
    if (!fields.has(dateField) && !fields.has(offsetField)) continue;
    const [instant, offset] = instantOf(date);
    if (fields.has(dateField)) values[dateField] = instant;
    if (fields.has(offsetField)) values[offsetField] = offset;
  }
  return values;
}

export function instantOf(text: string): [string, number] {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:(Z)|([+-])(\d{2}):(\d{2}))$/.exec(text);
  if (match === null) throw new Error(`unreadable git date ${JSON.stringify(text)}`);
  return [new Date(text).toISOString(), match[2] === 'Z' ? 0 : (match[3] === '-' ? -1 : 1) * (Number(match[4]) * 60 + Number(match[5]))];
}
