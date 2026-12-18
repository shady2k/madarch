import { Value } from 'typebox/value';
import type { ReadContext } from '../graph/graphql-read.js';
import type { ReadRef } from '../graph/read-reference.js';
import { sharedReadSnapshot, type GraphReadOwner } from '../graph/shared-read-snapshot.js';
import { fileRepositoryOf, resolveFileText, type FileTextRole } from '../knowledge/file-text-kind.js';
import { visibleSourcePath } from '../knowledge/product-pinned-source.js';
import { byCodePoint } from '../model/order.js';
import type { AgentSourceReads } from '../plugin/agent-source.js';
import { canonicalEntity } from '../plugin/results.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { PluginKeyValues, type PluginEntityRef, type PluginEvidence } from '../plugin/protocol.js';
import type { RepositoryPin } from '../plugin/repository-snapshot.js';
import { graphRef } from '../graph/read-reference-argument.js';
import { evidenceSupport } from '../graph/shared-read-data.js';

export async function agentEntityIdentity(read: ReadContext, ref: ReadRef, depth = 0): Promise<{ uid: string; ref: PluginEntityRef } | undefined> {
  if (depth >= 16) return undefined;
  const entity = await read.taskEntity(ref);
  if (entity === undefined || typeof entity === 'string') return undefined;
  const [address] = await read.taskIdentities([entity]);
  if (address === undefined || !Value.Check(PluginKeyValues, address.key)) return undefined;
  const parents: Record<string, PluginEntityRef> = {};
  for (const [role, parent] of Object.entries(address.keyEdges ?? {})) {
    const held = await agentEntityIdentity(read, parent, depth + 1);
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
        (await agentEntityIdentity(atTime(at), parsed.data))?.ref);
    },
    async target(ref: unknown) {
      const parsed = graphRef.safeParse(ref);
      if (!parsed.success) return undefined;
      const resolved = await sharedReadSnapshot(owner, folder, manifests, async ({ at, atTime }) => {
        const read = atTime(at);
        const held = await agentEntityIdentity(read, parsed.data);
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
      const { path, commit, digest, source } = evidence;
      if (source === undefined && commit === undefined && (path === undefined || digest === undefined)) return true;
      const effectivePath = path ?? (typeof source?.key?.['path'] === 'string' ? source.key['path'] : undefined);
      if (effectivePath === undefined || !withinPaths(effectivePath)) return false;
      const matches = await sharedReadSnapshot(owner, folder, manifests, async ({ at, atTime, manifest }) => {
        const read = atTime(at);
        const roles = resolveFileText(manifest);
        if (roles.parent === undefined) return [];
        const proven = new Map<string, File>();
        for (const pin of pins) {
          if (commit !== undefined && commit !== pin.commit) continue;
          for (const [kind, field] of roles.repositories) {
            const sourceRef = {
              kind: roles.kind, key: { [roles.path]: effectivePath },
              keyEdges: { [roles.parent.role]: { kind, key: { [field]: pin.id } } },
            };
            const entity = await read.taskEntity(sourceRef);
            if (entity === undefined || typeof entity === 'string') continue;
            const file = await read.taskFile(entity, false);
            if (file === undefined || file.repository !== pin.id || file.path !== effectivePath) continue;
            const support = await evidenceSupport(read, manifest, entity, { ...file, commit: pin.commit }, sourceRef);
            if (support === undefined || (digest !== undefined && support.digest !== digest)) continue;
            if (source !== undefined && (support.source === undefined || canonicalEntity(source) !== canonicalEntity(support.source as PluginEntityRef))) continue;
            const target = await agentEntityIdentity(read, support.target as ReadRef);
            if (target !== undefined && canonicalEntity(target.ref) === canonicalEntity(evidence.target)) proven.set(entity.uid, file);
          }
        }
        return [...proven.values()];
      });
      // Follow the reader out of the graph snapshot and verify the pinned Git object.
      const verified = await Promise.all((matches ?? []).map(inPin));
      return verified.some(Boolean);
    },
  };
}

/**
 * How many parent roles a recorded key-edge chain may name before the check stops trusting it: a catalogue's chains are
 * short (`code.field` -> `code.symbol` -> `code.file` -> `code.repository`), and a chain deeper than this is no scope a
 * question can be proven to stand in (ALX-3329).
 */
const recordedKeyEdgeDepth = 8;

/** The nearest ancestor one recorded key-edge chain names by `matches`, walked to its ends within the bounded depth. */
function nearestRecordedAncestor(
  keyEdges: Readonly<Record<string, PluginEntityRef>>, matches: (parent: PluginEntityRef) => boolean, depth = 0,
): PluginEntityRef | undefined {
  if (depth > recordedKeyEdgeDepth) return undefined;
  const parents = Object.keys(keyEdges).sort(byCodePoint).flatMap(role => {
    const parent = keyEdges[role];
    return parent === undefined ? [] : [parent];
  });
  const direct = parents.find(matches);
  if (direct !== undefined) return direct;
  for (const parent of parents) {
    const found = nearestRecordedAncestor(parent.keyEdges ?? {}, matches, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The repository a file stands in as a RECORDED input names it: read from the key edges the row itself carries, never
 * from a second look at the graph, so an earlier-version snapshot keeps the identity and the time it recorded while the
 * run's pin set still decides whether it is an input of this run (ALX-2113). The chain is followed to its ends: a symbol
 * or a field names its file through a parent role, and the file names its repository (ALX-3329).
 */
export function recordedRepositoryOf(manifest: KindsManifest, keyEdges: Readonly<Record<string, PluginEntityRef>>): string | undefined {
  const binding = manifest.semanticBindings?.get('repository');
  const field = binding?.fields['name'];
  if (binding === undefined || field === undefined) return undefined;
  const name = nearestRecordedAncestor(keyEdges, parent => parent.kind === binding.kind)?.key[field];
  return typeof name === 'string' ? name : undefined;
}

/**
 * Whether this visible entity stands inside the unit's read scope (ALX-3329): the repository the entity
 * was recorded under is one of this run's pins, and the file it was read from is visible and inside the selected paths.
 * The entity's own key-edge chain decides, so a derivative of an unpinned repository, of an excluded file or of a file
 * outside `wiring.paths` is no target of a question — a check of the direct parents alone let those through.
 */
export function agentTargetInScope(input: {
  readonly manifest: KindsManifest;
  readonly fileText: FileTextRole;
  readonly pins: readonly { readonly id: string }[];
  readonly withinPaths: (path: string) => boolean;
  readonly candidate: PluginEntityRef;
}): boolean {
  const { manifest, fileText, pins, withinPaths, candidate } = input;
  const keyEdges = candidate.keyEdges ?? {};
  const file = candidate.kind === fileText.kind ? candidate : nearestRecordedAncestor(keyEdges, parent => parent.kind === fileText.kind);
  const repoBinding = manifest.semanticBindings?.get('repository');
  const directory = manifest.semanticBindings?.get('directory');
  const selfRepository = repoBinding?.kind === candidate.kind ? candidate.key[repoBinding.fields['name'] ?? ''] : undefined;
  const repository = typeof selfRepository === 'string' ? selfRepository : recordedRepositoryOf(manifest, keyEdges)
    ?? (file === undefined ? undefined : fileRepositoryOf(fileText, file.keyEdges ?? {}));
  if (repository === undefined) return candidate.kind !== fileText.kind;
  const path = directory?.kind === candidate.kind ? candidate.key[directory.fields['path'] ?? ''] : file?.key[fileText.path];
  return pins.some(pin => pin.id === repository) &&
    (typeof path !== 'string' || (visibleSourcePath(path, fileText.exclusions) && withinPaths(path)));
}
