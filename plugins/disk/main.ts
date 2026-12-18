import { createHash } from 'node:crypto';
import type { ExtractContext, EntityRef, Unit, UnitResult, VertexResult, EdgeResult } from 'madarch-plugin-sdk';
import { classMatcher, readRepositoryTree, type FileClassRule, type RepositoryAt } from './reader.js';
import { retainedFileFits } from './partition.js';

/**
 * How long a pass over a repository's files may run before it hands the loop back: the host stops a plugin that stays
 * silent past its heartbeat deadline, and a whole tree's facts are built one file at a time with no request in between
 * (madarch-64o5.74). The work does not change; only where it yields.
 */
const LOOP_YIELD_MS = 20;
async function yieldToLoop(): Promise<void> {
  await new Promise<void>((done) => setTimeout(done, 0));
}

/** Reads pinned objects itself; the host supplies only read-only mounts and pin metadata. */
export async function extract(unit: Unit, context: ExtractContext): Promise<UnitResult> {
  const inputs = unit.inputs as { repositories: readonly RepositoryAt[]; inventoryDigests?: Readonly<Record<string, string>>; edgeOutputs: readonly { kind: string; from: string; to: string }[]; contract: { vertices: readonly { kind: string; fields: readonly { name: string }[]; keyEdges?: readonly { role: string }[] }[]; edges: readonly { kind: string }[] }; declaredKeyEdges?: Readonly<Record<string, readonly string[]>>; paths?: readonly string[]; keys?: readonly { repository?: string; path: string }[]; classRules?: readonly FileClassRule[]; exclude?: readonly string[]; product?: { kind: string; key: Record<string, string | number | boolean> } };
  if (!Array.isArray(inputs?.repositories)) throw new Error('disk needs pinned repository inputs');
  const vertices: VertexResult[] = [], edges: EdgeResult[] = [], problems: string[] = [], snapshots: { digest: string; content: string; about: EntityRef[] }[] = [];
  // A narrowed product declares only the kinds it holds; the immutable blob is its evidence support, and the selected
  // contract says whether it is installed. Evidence itself always stands on that snapshot (0039, item 31).
  const blobs = inputs.contract.vertices.some(vertex => vertex.kind === 'code.blob');
  const hasAbout = blobs && inputs.contract.edges.some(edge => edge.kind === 'code.blob-about');
  const edgeOutputs = new Set(inputs.edgeOutputs.map(edge => JSON.stringify([edge.kind, edge.from, edge.to])));
  const dirHasAbout = hasAbout && edgeOutputs.has(JSON.stringify(['code.blob-about', 'code.blob', 'code.directory']));
  const heldAbout: EdgeResult[] = [];
  const fileKey = ({ kind, key, keyEdges }: EntityRef): string => JSON.stringify([
    kind, key['path'], keyEdges?.['code.file-repository']?.key['name'],
  ]);
  const aboutKey = ({ from, to }: EdgeResult): string => JSON.stringify([
    to.key['path'], to.keyEdges?.['code.file-repository']?.key['name'], from.key['digest'],
  ]);
  let priorSnapshot: Promise<{
    readonly about: Map<string, EdgeResult>;
    readonly files: Map<string, VertexResult>;
    readonly withdrawnUnboundDigests: Set<string>;
    readonly withdrawnBoundDigests: Set<string>;
  }> | undefined;
  const retainedAbout = async (edge: EdgeResult): Promise<{ readonly edge: EdgeResult; readonly keepLegacyProof: boolean } | undefined> => {
    // Planning reads the pinned tree only. The keyed extraction can also see the support already published for its keys.
    if (!hasAbout || inputs.keys === undefined || context.graph?.ownFacts === undefined) return undefined;
    priorSnapshot ??= context.graph.ownFacts({}).then(current => {
      const withdrawnUnboundDigests = new Set<string>();
      const withdrawnBoundDigests = new Set<string>();
      for (const entry of current.withdrawnEvidenceTargets ?? []) {
        const target = 'target' in entry ? entry.target : entry;
        if (target.kind !== 'code.blob' || typeof target.key['digest'] !== 'string') continue;
        const digest = String(target.key['digest']);
        const boundSource = 'target' in entry ? entry.source : undefined;
        if (boundSource === undefined) withdrawnUnboundDigests.add(digest);
        else withdrawnBoundDigests.add(JSON.stringify([digest, fileKey(boundSource)]));
      }
      return {
        about: new Map(current.edges.filter(item =>
          item.kind === 'code.blob-about' && item.from.kind === 'code.blob' && item.to.kind === 'code.file',
        ).map(item => [aboutKey(item), item])),
        files: new Map(current.vertices.filter(item => item.kind === 'code.file').map(item => [fileKey(item), item])),
        withdrawnUnboundDigests,
        withdrawnBoundDigests,
      };
    });
    const snapshot = await priorSnapshot;
    const standing = snapshot.about.get(aboutKey({ ...edge, to: pruned(edge.to) }));
    if (standing === undefined) return undefined;
    const priorFile = snapshot.files.get(fileKey(pruned(edge.to)));
    const targetDigest = String(edge.from.key['digest'] ?? '');
    const targetWithdrawn = snapshot.withdrawnUnboundDigests.has(targetDigest)
      || snapshot.withdrawnBoundDigests.has(JSON.stringify([targetDigest, fileKey(pruned(edge.to))]));
    const keepLegacyProof = priorFile?.evidence?.target.kind === 'code.blob'
      && priorFile.evidence.target.key['digest'] === targetDigest
      && priorFile.evidence.source === undefined
      && !targetWithdrawn;
    return { edge: standing, keepLegacyProof };
  };
  const classify = classMatcher(inputs.classRules ?? []);
  for (const pin of inputs.repositories) {
    if (context.signal.aborted) throw new Error('disk extraction cancelled');
    // A partitioned key is the kind's own key: after 0039 the repository is the key edge, not a field of the key, so a
    // key that names no repository belongs to every pinned repository and the tree read decides which one holds it.
    const wanted = inputs.keys === undefined ? undefined : [...new Set(inputs.keys.filter(key => key.repository === undefined || key.repository === pin.repository).map(key => key.path))];
    // The declared knowledge narrows the read itself: a key, the fill's paths, and the product's own exclusions are
    // settled before any file's bytes are fetched, so a whole tree costs what its published knowledge costs
    // (madarch-64o5.74; the owner's exclusions, madarch-64o5.83).
    const tree = await readRepositoryTree(pin, {
      fileFacts: unit.kind === 'code.file',
      ...(wanted === undefined ? {} : { paths: wanted }),
      ...(inputs.paths === undefined ? {} : { scope: inputs.paths }),
      ...(inputs.exclude === undefined ? {} : { exclude: inputs.exclude }),
    });
    for (const gap of tree.gaps) problems.push(`${pin.repository}: ${gap.what}: ${gap.reason}`);
    if (wanted !== undefined && tree.files.length === 0) continue;
    const repository = { kind: 'code.repository', key: { name: pin.repository } };
    const published = inputs.inventoryDigests === undefined ? undefined : Object.hasOwn(inputs.inventoryDigests, pin.repository) ? inputs.inventoryDigests[pin.repository] : undefined;
    if (published === undefined && (inputs.inventoryDigests !== undefined || (wanted !== undefined && unit.kind !== 'code.file'))) {
      throw new Error(`${pin.repository}:1: no repository inventory was published for Git commit ${pin.commit}`);
    }
    const inventoryContent = published === undefined && unit.kind !== 'code.file' ? JSON.stringify(tree.inventory) : undefined;
    const inventoryDigest = published ?? (inventoryContent === undefined ? undefined : createHash('sha256').update(inventoryContent).digest('hex'));
    const treeSnapshot = tree.gaps.length === 0 && inputs.keys === undefined && inputs.paths === undefined ? inventoryDigest : undefined;
    const inventoryTarget = inventoryDigest === undefined ? undefined : { kind: 'code.blob', key: { digest: inventoryDigest } };
    const inventoryBacked = hasAbout && (unit.kind === 'code.repository' || published !== undefined);
    if (unit.kind === 'code.repository' && inventoryDigest !== undefined && inventoryContent !== undefined) snapshots.push({ digest: inventoryDigest, content: inventoryContent, about: [repository] });
    const evidence = inventoryTarget === undefined ? undefined : { target: inventoryTarget, ...(inventoryBacked ? { source: repository } : {}), commit: pin.commit };
    vertices.push({ ...repository, values: { url: tree.repository.url, default_branch: pin.defaultBranch ?? null, ...(treeSnapshot === undefined ? {} : { tree_snapshot: treeSnapshot }) }, evidence });
    // The product that pinned this repository refers to it (0039, item 1): the host names the product's own vertex, and
    // the edge carries the same inventory evidence as the vertex it ends at. A product with no home kind is named here
    // by nothing. Every pinned repository a turn reads is one the product's manifest linked, so the edge is stated for
    // each of them and the product's own checkout never reaches this plugin (ALX-1937).
    if (inputs.product !== undefined) edges.push({ kind: 'product.uses-repository', from: inputs.product, to: repository, evidence });
    const folders = new Set<string>();
    // The reader narrowed the tree by the fill's paths and the product's own exclusions (madarch-64o5.83): every file it
    // answered is one the product publishes, and the long pass over them hands the loop back as it goes.
    const needsFileFacts = unit.kind === 'code.file'
      || edgeOutputs.has(JSON.stringify(['code.contains', 'code.directory', 'code.file']))
      || edgeOutputs.has(JSON.stringify(['code.contains', 'code.repository', 'code.file']))
      || edgeOutputs.has(JSON.stringify(['code.file-directory', 'code.file', 'code.directory']));
    let lastYield = Date.now();
    for (const file of tree.files) {
      if (Date.now() - lastYield >= LOOP_YIELD_MS) { await yieldToLoop(); lastYield = Date.now(); }
      let folder = file.path.slice(0, file.path.lastIndexOf('/'));
      if (!file.path.includes('/')) folder = '';
      while (folder !== '') { folders.add(folder); const at = folder.lastIndexOf('/'); folder = at < 0 ? '' : folder.slice(0, at); }
      if (!needsFileFacts) continue;
      const entity = { kind: 'code.file', key: { path: file.path }, keyEdges: { 'code.file-repository': repository } };
      const parent = file.path.includes('/') ? { kind: 'code.directory', key: { path: file.path.slice(0, file.path.lastIndexOf('/')) }, keyEdges: { 'code.directory-repository': repository } } : repository;
      const fileClass = classify(file.path);
      // The facts one file publishes: its vertex and the edges that place it, each naming the evidence target the caller
      // chose. A file's text and its Git tree row both answer for the same pinned bytes, so the choice moves no fact.
      const factsOf = (target: EntityRef, fileSource?: EntityRef): { vertex: VertexResult; edges: EdgeResult[] } => {
        const fileEvidence = { target, ...(fileSource === undefined ? {} : { source: fileSource }), commit: pin.commit, path: file.path };
        const vertex: VertexResult = { ...entity, values: { mode: file.mode, blob: file.blob, bytes: file.bytes, form: file.form, lines: file.lines, language: file.language, languages: file.candidates, ...(fileClass === undefined ? {} : { class: fileClass }) }, evidence: fileEvidence };
        const placed: EdgeResult[] = [{ kind: 'code.contains', from: parent, to: entity, evidence: fileEvidence }];
        if (parent.kind === 'code.directory') placed.push({ kind: 'code.file-directory', from: entity, to: parent, evidence: fileEvidence });
        return { vertex, edges: placed };
      };
      // Every file cites its own text or stable tree row, never the whole-repository inventory.
      const row = JSON.stringify([[file.path, file.blob]]);
      const rowDigest = createHash('sha256').update(row).digest('hex');
      const rowTarget = { kind: 'code.blob', key: { digest: rowDigest } };
      const text = file.content;
      let target = rowTarget;
      let fileSource: EntityRef | undefined = hasAbout ? entity : undefined;
      if (text !== null) {
        const digest = createHash('sha256').update(text).digest('hex');
        const textTarget = { kind: 'code.blob', key: { digest } };
        const blob = { ...textTarget, values: { content: text } };
        const withText = factsOf(textTarget, fileSource);
        const about = { kind: 'code.blob-about', from: textTarget, to: entity };
        if (retainedFileFits(blob, withText.vertex, withText.edges, about)) {
          target = textTarget;
          snapshots.push({ digest, content: text, about: [entity] });
        } else {
          const standing = await retainedAbout(about);
          if (standing !== undefined) {
            // Equal file values keep their existing evidence in SDK reconciliation. Keep the matching about edge
            // too, so the old proof stays current, and keep an unambiguous legacy proof without rewriting it.
            target = textTarget;
            fileSource = standing.keepLegacyProof ? undefined : standing.edge.to;
            heldAbout.push(standing.edge);
          } else {
            target = rowTarget;
            snapshots.push({ digest: rowDigest, content: row, about: [entity] });
          }
        }
      } else {
        snapshots.push({ digest: rowDigest, content: row, about: [entity] });
      }
      const facts = factsOf(target, fileSource);
      vertices.push(facts.vertex);
      edges.push(...facts.edges);
    }
    const gitlinkContains: { folder: string; entity: EntityRef; linkEvidence: { target: EntityRef; source?: EntityRef; commit: string; path: string } | undefined }[] = [];
    for (const link of tree.gitlinks) {
      const entity = { kind: 'code.gitlink', key: { path: link.path }, keyEdges: { 'code.gitlink-repository': repository } };
      const linkEvidence = evidence === undefined ? undefined : { ...evidence, path: link.path };
      vertices.push({ ...entity, values: { commit_hash: link.commit }, evidence: linkEvidence });
      const target = inputs.repositories.find(candidate => candidate.url === link.otherRepository);
      if (target === undefined) problems.push(`${pin.repository}/${link.path}:1: submodule origin ${link.otherRepository} has no declared repository endpoint`);
      else edges.push({ kind: 'code.gitlink-other-repository', from: entity, to: { kind: 'code.repository', key: { name: target.repository } }, evidence: linkEvidence });
      let folder = link.path.includes('/') ? link.path.slice(0, link.path.lastIndexOf('/')) : '';
      gitlinkContains.push({ folder, entity, linkEvidence });
      while (folder !== '') { folders.add(folder); const at = folder.lastIndexOf('/'); folder = at < 0 ? '' : folder.slice(0, at); }
    }
    const needsDirFacts = unit.kind === 'code.directory'
      || edgeOutputs.has(JSON.stringify(['code.contains', 'code.directory', 'code.directory']))
      || edgeOutputs.has(JSON.stringify(['code.contains', 'code.repository', 'code.directory']))
      || (tree.gitlinks.length > 0 && edgeOutputs.has(JSON.stringify(['code.contains', 'code.directory', 'code.gitlink'])));
    const dirEvidenceMap = new Map<string, { target: EntityRef; source: EntityRef; commit: string; path: string }>();
    if (dirHasAbout && needsDirFacts && folders.size > 0) {
      const directFiles = new Map<string, [string, string, string][]>();
      for (const f of tree.files) {
        const at = f.path.lastIndexOf('/');
        if (at < 0) continue;
        const dir = f.path.slice(0, at);
        const list = directFiles.get(dir) ?? [];
        list.push([f.path.slice(at + 1), f.mode, f.blob]);
        directFiles.set(dir, list);
      }
      const directLinks = new Map<string, [string, string][]>();
      for (const l of tree.gitlinks) {
        const at = l.path.lastIndexOf('/');
        if (at < 0) continue;
        const dir = l.path.slice(0, at);
        const list = directLinks.get(dir) ?? [];
        list.push([l.path.slice(at + 1), l.commit]);
        directLinks.set(dir, list);
      }
      const directSubdirs = new Map<string, string[]>();
      for (const path of folders) {
        const at = path.lastIndexOf('/');
        if (at < 0) continue;
        const parent = path.slice(0, at);
        const list = directSubdirs.get(parent) ?? [];
        list.push(path);
        directSubdirs.set(parent, list);
      }
      const byDepth = [...folders].sort((a, b) => {
        const da = a.split('/').length, db = b.split('/').length;
        return da !== db ? db - da : a < b ? -1 : a > b ? 1 : 0;
      });
      const dirDigests = new Map<string, string>();
      for (const path of byDepth) {
        const dirEntity = { kind: 'code.directory', key: { path }, keyEdges: { 'code.directory-repository': repository } };
        const entries: ([string, string, string] | [string, string, string, string])[] = [
          ...(directFiles.get(path) ?? []).map(([name, mode, blob]): [string, string, string, string] => ['blob', name, mode, blob]),
          ...(directLinks.get(path) ?? []).map(([name, commit]): [string, string, string] => ['commit', name, commit]),
          ...(directSubdirs.get(path) ?? []).map((sub): [string, string, string] => ['tree', sub.slice(sub.lastIndexOf('/') + 1), dirDigests.get(sub)!]),
        ].sort((a, b) => a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
        let dirContent = JSON.stringify({ repository: pin.repository, path, entries });
        let dirDigest = createHash('sha256').update(dirContent).digest('hex');
        if (Buffer.byteLength(dirContent) > 400_000) {
          dirContent = JSON.stringify({ repository: pin.repository, path, merkle: dirDigest });
          dirDigest = createHash('sha256').update(dirContent).digest('hex');
        }
        dirDigests.set(path, dirDigest);
        snapshots.push({ digest: dirDigest, content: dirContent, about: [dirEntity] });
        dirEvidenceMap.set(path, { target: { kind: 'code.blob', key: { digest: dirDigest } }, source: dirEntity, commit: pin.commit, path });
      }
    }
    for (const item of gitlinkContains) {
      const from = item.folder === '' ? repository : { kind: 'code.directory', key: { path: item.folder }, keyEdges: { 'code.directory-repository': repository } };
      edges.push({ kind: 'code.contains', from, to: item.entity, evidence: (item.folder !== '' ? dirEvidenceMap.get(item.folder) : undefined) ?? evidence });
    }
    for (const path of [...folders].sort()) {
      const entity = { kind: 'code.directory', key: { path }, keyEdges: { 'code.directory-repository': repository } };
      const dirEvidence = dirEvidenceMap.get(path) ?? (evidence === undefined ? undefined : { ...evidence, path });
      vertices.push({ ...entity, evidence: dirEvidence });
      const parent = path.includes('/') ? { kind: 'code.directory', key: { path: path.slice(0, path.lastIndexOf('/')) }, keyEdges: { 'code.directory-repository': repository } } : repository;
      edges.push({ kind: 'code.contains', from: parent, to: entity, evidence: dirEvidence });
    }
    context.progress(vertices.length, undefined, pin.repository);
  }
  const output = inputs.contract.vertices.find(vertex => vertex.kind === unit.kind);
  if (output === undefined) throw new Error(`no selected output contract for ${unit.kind}`);
  const fields = new Set(output.fields.map(field => field.name));
  const selectedVertices = vertices.filter(vertex => vertex.kind === unit.kind).map(vertex => ({ ...vertex, ...(vertex.values === undefined ? {} : { values: Object.fromEntries(Object.entries(vertex.values).filter(([field]) => fields.has(field))) }) }));
  const selectedEdges = edges.filter(edge => edgeOutputs.has(JSON.stringify([edge.kind, edge.from.kind, edge.to.kind])));
  // A narrowed product declares only the kinds it holds: support (an immutable blob and its about edges) is published
  // only where the selected contract and edge outputs declare it, never because the plugin's own contract knows it.
  const wantedDigests = new Set<string>();
  if (blobs) {
    for (const vertex of selectedVertices) {
      const digest = vertex.evidence?.target.key['digest'];
      if (typeof digest === 'string') wantedDigests.add(digest);
    }
    for (const edge of selectedEdges) {
      const digest = edge.evidence?.target.key['digest'];
      if (typeof digest === 'string') wantedDigests.add(digest);
    }
  }
  const support = blobs
    ? snapshots.filter(snapshot => wantedDigests.has(snapshot.digest))
    : [];
  const supportEdges = hasAbout
    ? support.flatMap(snapshot => snapshot.about.map(to => ({ kind: 'code.blob-about', from: { kind: 'code.blob', key: { digest: snapshot.digest } }, to })))
    : [];
  // A parent role is the product's declaration too: after 0039 the reference is a key edge, and a narrowed product that
  // holds no such edge publishes an entity keyed by its own fields alone.
  type Keyed = { kind: string; key: Record<string, unknown>; keyEdges?: Record<string, import('madarch-plugin-sdk').EntityRef> };
  function pruned<T extends Keyed>(entity: T): T {
    if (entity.keyEdges === undefined) return entity;
    // The host states the product's key-edge roles for every kind a fact reaches; a caller that states none keeps the
    // plugin's own contract, which is the direct-call shape of this extraction.
    const roles = inputs.declaredKeyEdges !== undefined
      ? inputs.declaredKeyEdges[entity.kind]
      : inputs.contract.vertices.find(vertex => vertex.kind === entity.kind)?.keyEdges?.map(edge => edge.role);
    if (roles === undefined) return entity;
    const kept = Object.fromEntries(Object.entries(entity.keyEdges).filter(([role]) => roles.includes(role)).map(([role, parent]) => [role, pruned(parent)]));
    const { keyEdges: _dropped, ...rest } = entity;
    return (Object.keys(kept).length === 0 ? rest : { ...rest, keyEdges: kept }) as T;
  }
  const fact = <T>(held: T): T => {
    const record = held as Record<string, unknown>;
    const evidence = record['evidence'] as { target?: Keyed; source?: Keyed } | undefined;
    return {
      ...record,
      ...(record['from'] === undefined ? {} : { from: pruned(record['from'] as Keyed) }),
      ...(record['to'] === undefined ? {} : { to: pruned(record['to'] as Keyed) }),
      ...(evidence === undefined ? {} : {
        evidence: {
          ...evidence,
          ...(evidence.target === undefined ? {} : { target: pruned(evidence.target) }),
          ...(evidence.source === undefined ? {} : { source: pruned(evidence.source) }),
        },
      }),
    } as T;
  };
  return {
    vertices: [...new Map(support.map(snapshot => [snapshot.digest, { kind: 'code.blob', key: { digest: snapshot.digest }, values: { content: snapshot.content } }])).values(), ...selectedVertices].map(vertex => fact(pruned(vertex))),
    edges: [...heldAbout, ...supportEdges, ...selectedEdges].map(edge => fact(edge)),
    end: problems.length ? { state: 'partial', cause: problems.join('\n') } : { state: 'complete' },
  };
}
