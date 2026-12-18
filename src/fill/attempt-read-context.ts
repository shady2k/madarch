import { ReadContext, type EntityValue } from '../graph/graphql-read.js';
import { evidenceSupport, sourceSelector } from '../graph/shared-read-data.js';
import { withReadCatalogue, withReadCatalogueIn, type GraphReadOwner } from '../graph/shared-read-snapshot.js';
import type { OuterTransaction } from '../history-types.js';
import { publishedManifestOf } from '../graphql/manifest.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { agentEntityIdentity, agentTargetInScope } from './agent-command-targets.js';
import { attemptPaths } from './attempt-paths.js';
import type { PluginEntityRef } from '../plugin/protocol.js';
import type { AgentGraphReadSink } from './agent-exchange.js';

export function attemptReadContext(source: {
  owner: GraphReadOwner;
  folder: string;
  reads?: AgentSourceReads;
  onSourceRead?: (ask: Parameters<AgentSourceReads['readText']>[0]) => Promise<void>;
}, permitsPath?: (path: string) => boolean, onTextRead?: AgentGraphReadSink['tell']) {
  const manifests = new Map<string, KindsManifest>();
  async function graph<T>(answer: (read: ReadContext, manifest: KindsManifest) => Promise<T>, transaction?: OuterTransaction): Promise<T | undefined> {
    const read = (tx: OuterTransaction, manifest: KindsManifest) =>
      answer(ReadContext.forDevelopment(tx, manifest, publishedManifestOf(manifest), source.folder, undefined), manifest);
    return await (transaction === undefined ? withReadCatalogue(source.owner, manifests, read) : withReadCatalogueIn(transaction, manifests, read));
  }

  const paths = attemptPaths(source.reads, permitsPath, async ({ reader, entry }, range, forSubmission, tx) => {
    const result = await graph(async (read, manifest) => {
      const file = resolveFileText(manifest);
      if (file.parent === undefined) return undefined;
      for (const [kind, key] of file.repositories) {
        const sourceRef = { kind: file.kind, key: { [file.path]: entry.path }, keyEdges: {
          [file.parent.role]: { kind, key: { [key]: reader.repository } },
        } };
        const entity = await read.taskEntity(sourceRef);
        if (entity === undefined || typeof entity === 'string') continue;
        const citation = await evidenceSupport(read, manifest, entity, { path: entry.path, blob: entry.id, commit: reader.commit }, sourceRef);
        return { uid: entity.uid, kind: file.kind, field: sourceSelector(manifest, file.kind) ?? file.blob, citation };
      }
      return undefined;
    }, tx);
    if (forSubmission === true) return result?.citation;
    const ask = { repository: reader.repository, path: entry.path, blob: entry.id, moved: false, from: range.first, to: range.last };
    await source.onSourceRead?.(ask);
    if (result !== undefined) onTextRead?.({
      kind: result.kind, key: result.uid, field: result.field, label: entry.path,
      lineStart: range.first, lineEnd: range.last, bytes: range.bytes,
      source: { repository: reader.repository, path: entry.path },
    });
    return result?.citation;
  });

  return {
    inventory: paths.inventory,
    evidence: paths.evidence,
    verifiesCitation: paths.verifiesCitation,
    summaryCounts: async () => await graph(async (read, manifest) => {
      const file = resolveFileText(manifest);
      const directory = manifest.semanticBindings?.get('directory')?.kind;
      const repository = manifest.semanticBindings?.get('repository')?.kind;
      const inventory = [...(await paths.inventory()).values()];
      const kinds = [...manifest.kinds.values()].filter(kind => kind.name !== file.kind && kind.name !== directory &&
        kind.name !== repository && kind.evidence?.immutable !== true && kind.systemBase === undefined);
      const counts = await read.vertexCounts(kinds.filter(kind => !kind.keyEdges?.length).map(kind => kind.name));
      const scoped = await read.taskEntities(kinds.filter(kind => kind.keyEdges?.length).map(kind => kind.name));
      const references = await scopedReferences(read, scoped);
      const pins = (source.reads?.identity.linked ?? []).map(id => ({ id }));
      for (const candidate of references) {
        if (!agentTargetInScope({ manifest, fileText: file, pins, withinPaths: permitsPath ?? (() => true), candidate })) continue;
        counts.set(candidate.kind, (counts.get(candidate.kind) ?? 0) + 1);
      }
      counts.set(file.kind, inventory.length);
      if (repository !== undefined) counts.set(repository, new Set(inventory.map(file => file.reader.repository)).size);
      if (directory !== undefined) {
        const folders = new Set<string>();
        for (const file of inventory) {
          for (let i = file.entry.path.indexOf('/'); i !== -1; i = file.entry.path.indexOf('/', i + 1)) {
            folders.add(file.reader.repository + '/' + file.entry.path.slice(0, i));
          }
        }
        counts.set(directory, folders.size);
      }
      return counts;
    }),
    ls: paths.ls,
    cat: paths.cat,
    grep: paths.grep,
    show: async (kind: string) => {
      const entries = await paths.inventory();
      return await graph(async (read, manifest) => {
        const limit = 20;
        const declaration = manifest.kinds.get(kind);
        if (declaration === undefined) return null;
        const file = resolveFileText(manifest);
        const directory = manifest.semanticBindings?.get('directory');
        const repository = manifest.semanticBindings?.get('repository');
        const scopedFiles = [...entries.values()];
        const names = new Set<string>();
        if (kind === file.kind) for (const path of entries.keys()) names.add(path);
        else if (kind === repository?.kind) for (const item of scopedFiles) names.add(item.reader.repository);
        else if (kind === directory?.kind) {
          for (const { path, entry } of scopedFiles) {
            const repositoryPrefixLength = path.length - entry.path.length;
            for (let boundary = path.indexOf('/', repositoryPrefixLength); boundary !== -1; boundary = path.indexOf('/', boundary + 1)) {
              names.add(path.slice(0, boundary));
            }
          }
        } else if (declaration.evidence?.immutable !== true) {
          const pageSize = limit + 1;
          const pins = (source.reads?.identity.linked ?? []).map(id => ({ id }));
          const withinPaths = permitsPath ?? (() => true);
          // Read pages in one snapshot until the scoped, distinct labels fill the view.
          for (let offset = 0; names.size <= limit; offset += pageSize) {
            const matches = await read.developmentMatches('', [kind], pageSize, { offset });
            for (const match of matches) {
              if (declaration.keyEdges?.length) {
                const resolved = await agentEntityIdentity(read, { uid: match.node.uid });
                if (resolved === undefined || !agentTargetInScope({
                  manifest, fileText: file, pins, withinPaths, candidate: resolved.ref,
                })) continue;
              }
              const label = match.labelAssertion === null ? match.match.value : match.label;
              if (label) names.add(label.replaceAll('\r', ' ').replaceAll('\n', ' '));
              if (names.size > limit) break;
            }
            if (matches.length < pageSize || offset + matches.length >= (matches[0]?.total ?? Infinity)) break;
          }
        }
        const rows = [...names].slice(0, limit);
        if (names.size > rows.length) rows.push('[more entries available]');
        return paths.show(kind, declaration.descriptions?.en, rows);
      });
    },
  };
}

/** Resolve each key role in batches over the same snapshot. No entity lookup per counted vertex. */
async function scopedReferences(read: ReadContext, entities: readonly EntityValue[]): Promise<PluginEntityRef[]> {
  const parents = new Map<string, Awaited<ReturnType<ReadContext['taskParentBatch']>>[number]>();
  type Identity = Pick<EntityValue, 'nodeId' | 'kind' | 'key'>;
  let pending = new Map<string, Identity>(entities.map(entity => [entity.nodeId, entity]));
  for (let depth = 0; depth < 9 && pending.size > 0; depth++) {
    const values = [...pending.values()];
    const batches = await read.taskParentBatch(values);
    pending = new Map();
    for (const [index, entity] of values.entries()) {
      const links = batches[index]!;
      parents.set(entity.nodeId, links);
      for (const { parent } of links) {
        if (parent !== undefined && !parents.has(parent.nodeId)) pending.set(parent.nodeId, parent);
      }
    }
    for (const entity of values) pending.delete(entity.nodeId);
  }
  function reference(entity: Identity, depth: number): PluginEntityRef | undefined {
    const links = parents.get(entity.nodeId);
    if (links === undefined || depth > 8) return undefined;
    const keyEdges: Record<string, PluginEntityRef> = {};
    for (const { role, parent } of links) {
      if (parent === undefined) return undefined;
      const ref = reference(parent, depth + 1);
      if (ref === undefined) return undefined;
      keyEdges[role] = ref;
    }
    return { kind: entity.kind, key: entity.key as PluginEntityRef['key'], keyEdges };
  }
  return entities.flatMap(entity => {
    const ref = reference(entity, 0);
    return ref === undefined ? [] : [ref];
  });
}
