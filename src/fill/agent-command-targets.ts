import { Value } from 'typebox/value';
import type { ReadContext } from '../graph/graphql-read.js';
import type { ReadRef } from '../graph/read-reference.js';
import { sharedReadSnapshot, type GraphReadOwner } from '../graph/shared-read-snapshot.js';
import { resolveFileText } from '../knowledge/file-text-kind.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import { canonicalEntity } from '../plugin/results.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { PluginKeyValues, type PluginEntityRef, type PluginEvidence } from '../plugin/protocol.js';
import type { RepositoryPin } from '../plugin/repository-snapshot.js';
import { graphRef } from '../graph/read-reference-argument.js';
import { evidenceSupport } from '../graph/shared-read-data.js';

async function identity(read: ReadContext, ref: ReadRef, depth = 0): Promise<{ uid: string; ref: PluginEntityRef } | undefined> {
  if (depth >= 16) return undefined;
  const entity = await read.taskEntity(ref);
  if (entity === undefined || typeof entity === 'string') return undefined;
  const [address] = await read.taskIdentities([entity]);
  if (address === undefined || !Value.Check(PluginKeyValues, address.key)) return undefined;
  const parents: Record<string, PluginEntityRef> = {};
  for (const [role, parent] of Object.entries(address.keyEdges ?? {})) {
    const held = await identity(read, parent, depth + 1);
    if (held === undefined) return undefined;
    parents[role] = held.ref;
  }
  return { uid: entity.uid, ref: {
    kind: address.kind, key: address.key, ...(address.keyEdges === undefined ? {} : { keyEdges: parents }),
  } };
}

function naturalReference(ref: ReadRef): ref is PluginEntityRef {
  return 'kind' in ref && Object.values(ref.keyEdges ?? {}).every(naturalReference);
}

export function agentCommandTargets(
  owner: GraphReadOwner, folder: string, pins: readonly RepositoryPin[], paths?: readonly string[],
  readPinned?: AgentSourceReads['readText'],
) {
  const manifests = new Map<string, KindsManifest>();
  const pinByName = new Map(pins.map(pin => [pin.id, pin]));
  const withinPaths = (path: string) => paths === undefined || paths.some(prefix =>
    path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));
  type File = { readonly repository: string; readonly path: string; readonly blob: string };
  async function inPin(file: File): Promise<boolean> {
    const found = await readPinned?.({ ...file, moved: false, from: 1, to: 1 });
    return found?.blob === file.blob && found.moved !== true;
  }
  return {
    withinPaths,
    async reference(ref: unknown): Promise<PluginEntityRef | undefined> {
      const parsed = graphRef.safeParse(ref);
      if (!parsed.success) return undefined;
      if (naturalReference(parsed.data)) return parsed.data;
      return await sharedReadSnapshot(owner, folder, manifests, async ({ at, atTime }) =>
        (await identity(atTime(at), parsed.data))?.ref);
    },
    async target(ref: unknown) {
      const parsed = graphRef.safeParse(ref);
      if (!parsed.success) return undefined;
      const resolved = await sharedReadSnapshot(owner, folder, manifests, async ({ at, atTime }) => {
        const read = atTime(at);
        const held = await identity(read, parsed.data);
        if (held === undefined) return undefined;
        const entity = await read.taskEntity({ uid: held.uid });
        if (entity === undefined || typeof entity === 'string') return undefined;
        const file = await read.taskFile(entity, false);
        return { ...held, file: file !== undefined && pinByName.has(file.repository) && withinPaths(file.path) ? file : undefined };
      });
      if (resolved?.file !== undefined && !await inPin(resolved.file)) return { ...resolved, file: undefined };
      return resolved;
    },
    verifyLocator: async (evidence: PluginEvidence) => {
      const { path, commit, digest } = evidence;
      if (commit === undefined && (path === undefined || digest === undefined)) return true;
      if (path === undefined || !withinPaths(path)) return false;
      const matches = await sharedReadSnapshot(owner, folder, manifests, async ({ at, atTime, manifest }) => {
        const read = atTime(at);
        const roles = resolveFileText(manifest);
        if (roles.parent === undefined) return [];
        const proven = new Map<string, File>();
        for (const pin of pins) {
          if (commit !== undefined && commit !== pin.commit) continue;
          for (const [kind, field] of roles.repositories) {
            const entity = await read.taskEntity({
              kind: roles.kind, key: { [roles.path]: path },
              keyEdges: { [roles.parent.role]: { kind, key: { [field]: pin.id } } },
            });
            if (entity === undefined || typeof entity === 'string') continue;
            const file = await read.taskFile(entity, false);
            if (file === undefined || file.repository !== pin.id || file.path !== path) continue;
            const support = await evidenceSupport(read, manifest, entity, { ...file, commit: pin.commit });
            if (support === undefined || (digest !== undefined && support.digest !== digest)) continue;
            const target = await identity(read, support.target as ReadRef);
            if (target !== undefined && canonicalEntity(target.ref) === canonicalEntity(evidence.target)) proven.set(entity.uid, file);
          }
        }
        return [...proven.values()];
      });
      // Follow the reader out of the graph snapshot and verify the pinned Git object.
      const verified = await Promise.all((matches ?? []).map(inPin));
      return verified.filter(Boolean).length === 1;
    },
  };
}
