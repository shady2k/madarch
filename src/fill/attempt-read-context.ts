import { ReadContext } from '../graph/graphql-read.js';
import { evidenceSupport, sourceSelector } from '../graph/shared-read-data.js';
import { withReadCatalogue, type GraphReadOwner } from '../graph/shared-read-snapshot.js';
import { publishedManifestOf } from '../graphql/manifest.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { agentEntityIdentity, agentTargetInScope } from './agent-command-targets.js';
import { attemptPaths } from './attempt-paths.js';
import type { AgentGraphReadSink } from './agent-exchange.js';

export function attemptReadContext(source: {
  owner: GraphReadOwner;
  folder: string;
  reads?: AgentSourceReads;
  onSourceRead?: (ask: Parameters<AgentSourceReads['readText']>[0]) => Promise<void>;
}, permitsPath?: (path: string) => boolean, onTextRead?: AgentGraphReadSink['tell']) {
  const manifests = new Map<string, KindsManifest>();
  async function graph<T>(answer: (read: ReadContext, manifest: KindsManifest) => Promise<T>): Promise<T | undefined> {
    return await withReadCatalogue(source.owner, manifests, async (tx, manifest) =>
      await answer(ReadContext.forDevelopment(tx, manifest, publishedManifestOf(manifest), source.folder, undefined), manifest));
  }

  const paths = attemptPaths(source.reads, permitsPath, async ({ reader, entry }, range) => {
    const result = await graph(async (read, manifest) => {
      const file = resolveFileText(manifest);
      if (file.parent === undefined) return undefined;
      for (const [kind, key] of file.repositories) {
        const entity = await read.taskEntity({ kind: file.kind, key: { [file.path]: entry.path }, keyEdges: {
          [file.parent.role]: { kind, key: { [key]: reader.repository } },
        } });
        if (entity === undefined || typeof entity === 'string') continue;
        const citation = await evidenceSupport(read, manifest, entity, { path: entry.path, blob: entry.id, commit: reader.commit });
        return { uid: entity.uid, kind: file.kind, field: sourceSelector(manifest, file.kind) ?? file.blob, citation };
      }
      return undefined;
    });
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
