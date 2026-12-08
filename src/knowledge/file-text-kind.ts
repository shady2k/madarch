import { endpointKindNames } from '../graph/contract.js';
import { fileTextKind, type KindsManifest } from '../product/manifest/kinds.js';
import { CATALOG_RAW_KINDS } from './catalog-starter.js';

/** The catalogue declarations a reader needs to identify a file and read its pinned text. */
export interface FileTextRole {
  readonly kind: string;
  readonly path: string;
  /** The SDK's legacy path slot when the catalogue declares the path only as a semantic value. */
  readonly inventoryPath: string;
  readonly blob: string;
  readonly mode: string | undefined;
  readonly removedAt: string | undefined;
  readonly exclusions: readonly string[];
  readonly parent: { readonly role: string; readonly edge: string; readonly direction: 'from' | 'to' } | undefined;
  readonly membership: { readonly edge: string; readonly direction: 'from' | 'to'; readonly line: number } | undefined;
  readonly repositories: ReadonlyMap<string, string>;
}

function readStarterFile() {
  for (const [kind, declaration] of Object.entries(CATALOG_RAW_KINDS)) {
    const fields = declaration['file-text'] as Record<string, unknown> | undefined;
    if (typeof fields?.['repository'] !== 'string' || typeof fields['path'] !== 'string' || typeof fields['blob'] !== 'string') continue;
    const parent = (declaration['key-edges'] as { role: string; edge: string; side: 'from' | 'to' }[] | undefined)
      ?.find(edge => edge.role === fields['repository']);
    return {
      kind, path: fields['path'], blob: fields['blob'], repository: fields['repository'],
      parent: parent === undefined ? undefined : { role: parent.role, edge: parent.edge, direction: parent.side },
      exclusions: (declaration['exclude'] as readonly string[] | undefined) ?? [],
    };
  }
  throw new Error(`${import.meta.dir}/../../catalog:1: no kind declares the required file-text roles`);
}

let starter: ReturnType<typeof readStarterFile> | undefined;

/** Resolve against the published manifest. A manifest that predates file-text uses the starter role. */
export function resolveFileText(manifest?: KindsManifest): FileTextRole {
  const starterFile = starter ??= readStarterFile();
  const declared = manifest === undefined ? undefined : fileTextKind(manifest);
  const previous = declared === undefined ? manifest?.semanticBindings?.get('file') : undefined;
  const kind = declared?.name ?? (manifest?.kinds.has(starterFile.kind) ? starterFile.kind : previous?.kind ?? starterFile.kind);
  const definition = manifest?.kinds.get(kind);
  const fields = declared?.fileText;
  const binding = manifest?.semanticBindings?.get('repository');
  const legacyParent = previous?.edges?.['repository'];
  const role = fields?.['repository'] ?? starterFile.repository;
  const parent = definition?.keyEdges?.find(edge => edge.role === role)
    ?? (previous?.kind === kind && definition?.keyEdges?.length === 1 ? definition.keyEdges[0] : undefined)
    ?? (declared === undefined && kind === starterFile.kind ? starterFile.parent : undefined);
  const membership = legacyParent === undefined ? parent === undefined ? undefined : { ...parent, line: 1 }
    : { edge: legacyParent.kind, direction: legacyParent.direction, line: legacyParent.line };
  const edge = parent === undefined ? undefined : manifest?.edges?.get(parent.edge);
  const declarations = [...(manifest?.kinds.values() ?? [])];
  const ends = edge === undefined ? (binding === undefined ? [] : [binding.kind])
    : endpointKindNames(parent?.direction === 'from' ? edge.to : edge.from, declarations);
  const repositories = new Map<string, string>();
  for (const name of ends) {
    const keys = manifest?.kinds.get(name)?.key;
    const field = binding?.kind === name ? binding.fields['name'] : undefined;
    const address = field ?? (keys?.length === 1 ? keys[0] : undefined);
    if (address !== undefined) repositories.set(name, address);
  }
  const path = fields?.['path'] ?? (previous?.kind === kind ? previous.fields['path'] : undefined) ?? starterFile.path;
  const optional = (role: string, legacy: string) =>
    fields?.[role] ?? definition?.fields?.find(field => field.name === legacy)?.name;
  return {
    kind, path, inventoryPath: declared === undefined ? starterFile.path : path,
    blob: fields?.['blob'] ?? starterFile.blob,
    mode: optional('mode', 'mode'), removedAt: optional('removed-at', 'removed_at'),
    exclusions: definition?.exclude ?? (declared === undefined ? starterFile.exclusions : []),
    parent, membership, repositories,
  };
}

/** Read the repository address from the file's declared key edge. */
export function fileRepositoryOf(file: FileTextRole, keyEdges: Readonly<Record<string, { readonly kind: string; readonly key: Readonly<Record<string, unknown>> }>>): string | undefined {
  const reference = file.parent === undefined ? undefined : keyEdges[file.parent.role];
  if (reference === undefined) return undefined;
  const key = file.repositories.get(reference.kind);
  const values = Object.values(reference.key);
  const value = key === undefined && file.repositories.size === 0 && values.length === 1 ? values[0] : key === undefined ? undefined : reference.key[key];
  return typeof value === 'string' ? value : undefined;
}
