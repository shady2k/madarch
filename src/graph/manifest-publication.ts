/** Validate a product's declarations once, then publish only metadata through the graph writer. */
import { isAbsolute, join, relative, resolve } from 'node:path';
import { decodeManifestValue as decode, encodeManifestValue as encode } from './manifest-value.js';
import { reconcileDisputes } from './disputes.js';
import { withSpan } from '../obs/trace.js';
import { installationReadSelection, readKindAssertions, readKindsAssertions, type AssertionRecord } from './records.js';
import type { DatabaseOwner } from '../adapters/database-owner.js';
import { SQL_TRANSACTION_KINDS, type SqlExecutor } from '../sql-driver.js';
import { assertionValueTableName, graphContractVersion, type EdgeDraft, type EdgeRemovalDraft, type GraphContract, type VertexDraft, type VertexRemovalDraft } from '../graph/contract.js';
import { MANIFEST_CAPABILITY, MANIFEST_CONTRACT, manifestDeclaration, MANIFEST_DEPENDS_ON, MANIFEST_RELATION_EDGE, withManifestContract } from '../graph/manifest-contract.js';
import { acquireGraphWriteLock, bindWriteCapability, bootstrapWriteIdentity, preparePublicationContract, publishGraphDrafts, publishStartupOperation, resolveEntityRefs, writeAssertion, writeAssertions, type GraphDrafts, type WriteCapability } from '../graph/write.js';
import { newUid } from './uid.js';
import { runningVersion } from '../product/version.js';
import { vertexKindPresentSql, withAssertionContract } from './system-contract.js';
import { sha256Hex } from './digest.js';
import { byCodePoint } from '../model/order.js';
import { PRODUCT_TEMPLATES_FOLDER } from '../product/manifest/paths.js';
import { templatePathsBelow } from '../page-contract/template.js';
import { canonicalJson } from '../model/canonical.js';
import { headCommitOf } from '../product/fill-updates.js';
import { KINDS_FILE, readKinds, readKindsFrom, writeCatalogueLanguage, declarationContent, declarationText, type Finding, type KindsFileSource, type KindsManifest } from '../product/manifest/kinds.js';
import { sanitizeRepositoryUrl } from '../plugin/repository-input.js';
import { workingTreeFiles } from '../plugin/product-files.js';
import { parseFillStageConfiguration } from '../product/manifest/fill-config.js';
import { engineFirstFillStages, firstFillOf, readWorkflowsFrom, workflowDependenciesOf, WORKFLOWS_FILE } from '../product/manifest/workflows.js';
import { pluginDeclarationFindings } from '../plugin/manifest-source.js';
import { publishedManifestOf } from '../graphql/manifest.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { graphqlSchemaOf } from '../graphql/schema.js';
import { SchemaRefusal } from '../graphql/names.js';
import { writeProductEntity } from './start-entity.js';
import { MANIFEST_FILE, productEntityOf, productFromManifestText } from '../product/manifest.js';
import { readPublicationFingerprint } from './startup-read.js';
import { transactionMemoryIn } from './store-identity.js';
import { productPageTemplate } from '../knowledge/page-template-kind.js';
import { homeKind } from '../product/manifest/kinds.js';
import { publicationContractOf, publicationReadSelector } from './publication-contract.js';
import { evidenceSupportRoles } from './evidence-support.js';

// Raise this whenever publication logic changes, even when its input and contract stay the same.
const PUBLICATION_REVISION = 10;

export interface ValidatedManifests {
  readonly folder: string;
  readonly manifest: KindsManifest;
  readonly vertices: readonly VertexDraft[];
  readonly edges: readonly EdgeDraft[];
  /** The starter value sets, written as their own entities beside the catalogue's declarations. */
  readonly starterValues: readonly VertexDraft[];
  readonly templates: readonly VertexDraft[];
  readonly templatePaths: readonly string[];
  readonly snapshots: readonly VertexDraft[];
}
export type ManifestValidation = { readonly ok: true; readonly value: ValidatedManifests | undefined } | { readonly ok: false; readonly findings: readonly Finding[]; readonly templatePaths: readonly string[] };

/** What the installation of one producer resolved to in one store, while that store stands. */
interface InstallationStamp {
  readonly productOk: boolean;
  readonly sourceOk: boolean;
  readonly validWindowOk: boolean;
  readonly productMaxId: string;
  readonly pluginMaxId: string;
  readonly mergeMaxId: string;
  readonly instMaxId: string;
  readonly scopeMaxId: string;
  readonly versionMaxId: string;
  readonly labelMaxId: string;
  readonly mergeStateMaxId: string;
  readonly instSlotSeq: string;
  readonly subjectMaxEdgeId: string;
}
interface InstalledBinding {
  readonly productId: number;
  readonly productUid: string;
  readonly sourceId: number;
  readonly sourceUid: string;
  readonly installation: string;
  readonly version: string;
  readonly label: string;
  readonly authorExistence: ReturnType<typeof startupAuthorExistence>;
  readonly watchedSubjects: readonly string[];
  readonly nextTransitionAt: string | null;
  readonly stamp: InstallationStamp;
}
interface InstallationIdentity extends Record<string, unknown> { readonly id: number; readonly uid: string; readonly key: Record<string, unknown> }
/**
 * The installation a producer wrote once: its product and plugin identities were discovered from
 * the graph and its metadata asserted, and neither moves afterwards — a plugin's identity is its
 * producer and scope, and a producer publishes one plugin (madarch-64o5.176). Remembered per
 * producer, contract revision and granted permissions, so a process binds its writer from what it
 * already installed instead of rebuilding the rights from the graph on every transaction; the
 * store's own token (store-identity.ts) empties it when the schema is replaced. What a remembered
 * installation may not skip is whether it still stands as it wrote it: the product and the plugin's
 * own metadata are read as one batch under the graph write lock, and a store that lost them — a
 * start over, or a store this process has not seen — is discovered again.
 */
const installedBindings = new WeakMap<DatabaseOwner, { readonly token: string; readonly value: Map<string, InstalledBinding> }>();
const pendingBindings = new WeakMap<SqlExecutor, Promise<void>>();

async function readInstallationStamp(
  tx: SqlExecutor,
  productId: number,
  productUid: string,
  sourceId: number,
  sourceUid: string,
  nextTransitionAt: string | null,
  watchedSubjects: readonly string[],
): Promise<InstallationStamp> {
  return await withSpan('graph.manifest-publication.installationStamp', { 'db.system': 'postgres' }, async () => {
    const row = (await tx.query<{
      product_ok: boolean; source_ok: boolean; valid_window_ok: boolean;
      product_max_id: string; plugin_max_id: string; merge_max_id: string;
      inst_max_id: string; scope_max_id: string; version_max_id: string;
      label_max_id: string; merge_state_max_id: string; inst_slot_seq: string;
      subject_max_edge_id: string;
    }>(`WITH
      subject_kind AS MATERIALIZED (SELECT id FROM entity WHERE name='system.assertion-subject' AND sort='edge'),
      product_kind AS MATERIALIZED (SELECT id FROM entity WHERE name='system.product' AND sort='node'),
      plugin_kind AS MATERIALIZED (SELECT id FROM entity WHERE name='plugin' AND sort='node'),
      merge_kind AS MATERIALIZED (SELECT id FROM entity WHERE name='system.merge' AND sort='node')
      SELECT
        EXISTS (SELECT 1 FROM node WHERE id=$1::bigint AND uid=$2::uuid) AS product_ok,
        EXISTS (SELECT 1 FROM node WHERE id=$3::bigint AND uid=$4::uuid) AS source_ok,
        ($5::timestamptz IS NULL OR greatest(clock_timestamp(), transaction_timestamp()) < $5::timestamptz) AS valid_window_ok,
        coalesce((SELECT id FROM node WHERE entity_id=(SELECT id FROM product_kind) ORDER BY id DESC LIMIT 1), 0)::text AS product_max_id,
        coalesce((SELECT id FROM node WHERE entity_id=(SELECT id FROM plugin_kind) ORDER BY id DESC LIMIT 1), 0)::text AS plugin_max_id,
        coalesce((SELECT id FROM node WHERE entity_id=(SELECT id FROM merge_kind) ORDER BY id DESC LIMIT 1), 0)::text AS merge_max_id,
        coalesce((SELECT assertion_id FROM "${assertionValueTableName('plugin', 'vertex', 'installation')}" ORDER BY assertion_id DESC LIMIT 1), 0)::text AS inst_max_id,
        coalesce((SELECT assertion_id FROM "${assertionValueTableName('plugin', 'vertex', 'scope')}" ORDER BY assertion_id DESC LIMIT 1), 0)::text AS scope_max_id,
        coalesce((SELECT assertion_id FROM "${assertionValueTableName('plugin', 'vertex', 'version')}" ORDER BY assertion_id DESC LIMIT 1), 0)::text AS version_max_id,
        coalesce((SELECT assertion_id FROM "${assertionValueTableName('plugin', 'vertex', 'label')}" ORDER BY assertion_id DESC LIMIT 1), 0)::text AS label_max_id,
        coalesce((SELECT assertion_id FROM "${assertionValueTableName('system.merge', 'vertex', 'state')}" ORDER BY assertion_id DESC LIMIT 1), 0)::text AS merge_state_max_id,
        coalesce((SELECT recorded_sequence FROM assertion WHERE property='installation' AND context_id=1 ORDER BY recorded_sequence DESC LIMIT 1), 0)::text AS inst_slot_seq,
        coalesce((SELECT max(e.id) FROM unnest($6::bigint[]) AS target(id) CROSS JOIN LATERAL (
          SELECT attachment.id FROM edge attachment
          WHERE attachment.to_node=target.id AND attachment.entity_id=(SELECT id FROM subject_kind)
          OFFSET 0
        ) e), 0)::text AS subject_max_edge_id`,
    [String(productId), productUid, String(sourceId), sourceUid, nextTransitionAt, watchedSubjects])).rows[0]!;
    return {
      productOk: row.product_ok,
      sourceOk: row.source_ok,
      validWindowOk: row.valid_window_ok,
      productMaxId: String(row.product_max_id),
      pluginMaxId: String(row.plugin_max_id),
      mergeMaxId: String(row.merge_max_id),
      instMaxId: String(row.inst_max_id),
      scopeMaxId: String(row.scope_max_id),
      versionMaxId: String(row.version_max_id),
      labelMaxId: String(row.label_max_id),
      mergeStateMaxId: String(row.merge_state_max_id),
      instSlotSeq: String(row.inst_slot_seq),
      subjectMaxEdgeId: String(row.subject_max_edge_id),
    };
  });
}

async function readNextTransitionAt(tx: SqlExecutor, watchedSubjects: readonly string[]): Promise<string | null> {
  if (watchedSubjects.length === 0) return null;
  return await withSpan('graph.manifest-publication.nextTransitionAt', { 'db.system': 'postgres' }, async () => {
  const row = (await tx.query<{ next_transition: string | null }>(`WITH
    subject_kind AS MATERIALIZED (SELECT id FROM entity WHERE name='system.assertion-subject' AND sort='edge')
    SELECT min(boundary)::text AS next_transition
    FROM unnest($1::bigint[]) AS target(id)
    CROSS JOIN LATERAL (
      SELECT attachment.id FROM edge attachment
      WHERE attachment.to_node=target.id AND attachment.entity_id=(SELECT id FROM subject_kind)
      OFFSET 0
    ) att
    CROSS JOIN LATERAL (
      SELECT avs.assertion_id FROM assertion_vertex_subject avs
      WHERE avs.subject_edge_id=att.id
      OFFSET 0
    ) av
    CROSS JOIN LATERAL (
      SELECT a.valid_from, a.valid_to FROM assertion a
      WHERE a.assertion_id=av.assertion_id
      OFFSET 0
    ) a
    CROSS JOIN LATERAL (
      SELECT b FROM (VALUES
        (a.valid_to),
        (CASE WHEN a.valid_from > greatest(clock_timestamp(), transaction_timestamp()) THEN a.valid_from ELSE NULL END)
      ) AS v(b)
      WHERE b IS NOT NULL AND b > greatest(clock_timestamp(), transaction_timestamp())
    ) bounds(boundary)`, [watchedSubjects])).rows[0];
  return row?.next_transition ?? null;
  });
}

function sameInstallationStamp(left: InstallationStamp, right: InstallationStamp): boolean {
  return right.productOk
    && right.sourceOk
    && right.validWindowOk
    && left.productMaxId === right.productMaxId
    && left.pluginMaxId === right.pluginMaxId
    && left.mergeMaxId === right.mergeMaxId
    && left.instMaxId === right.instMaxId
    && left.scopeMaxId === right.scopeMaxId
    && left.versionMaxId === right.versionMaxId
    && left.labelMaxId === right.labelMaxId
    && left.mergeStateMaxId === right.mergeStateMaxId
    && left.instSlotSeq === right.instSlotSeq
    && left.subjectMaxEdgeId === right.subjectMaxEdgeId;
}

async function readStartupInstallations(tx: SqlExecutor, contract: GraphContract, products: readonly InstallationIdentity[], producer: string, installation: string): Promise<{ product: AssertionRecord | undefined; plugin: AssertionRecord | undefined; candidateIds: readonly string[] }> {
  // A historical value only identifies candidates. The batch resolves their current existence and key.
  // Include every candidate even when this process remembers an installation.
  const identities = await withSpan('graph.manifest-publication.installationCandidates', {}, async () => (await tx.query<InstallationIdentity>(`
    SELECT DISTINCT n.id,n.uid::text,n.key
    FROM "${assertionValueTableName('plugin', 'vertex', 'installation')}" value
    JOIN assertion_vertex_subject attachment USING (assertion_id)
    JOIN edge subject ON subject.id=attachment.subject_edge_id
    JOIN node n ON n.id=CASE WHEN ${vertexKindPresentSql('system.merge')}
      THEN graph_assertion_target(subject.to_node,value.assertion_id,1,statement_timestamp(),statement_timestamp())
      ELSE subject.to_node END
    WHERE value.value=$1
    ORDER BY n.id`, [installation])).rows);
  const [productsRead, pluginsRead] = await readKindsAssertions(tx, [
    { sort: 'vertex', kind: 'system.product', fields: [], identities: products },
    { sort: 'vertex', kind: 'plugin', fields: ['installation', 'scope', 'version', 'label'], identities },
  ], { ...installationReadSelection, contract });
  const productUid = products[0]?.uid;
  const plugins = pluginsRead!.filter(record => productUid !== undefined
    && record.values['installation'] === installation && record.values['scope'] === productUid);
  if (plugins.length > 1) {
    const uids = plugins.map(record => record.uid).sort(byCodePoint);
    throw new Error(`${import.meta.path}:90: ambiguous installed engine plugin ${producer} for product ${productUid}: ${uids.join(', ')}`);
  }
  return { product: productsRead![0], plugin: plugins[0], candidateIds: identities.map(row => String(row.id)) };
}

/**
 * The grant a trusted host source writes under: its producer names the source, and the one writer refuses a kind whose
 * reserved capability this source does not serve (madarch-64o5.151).
 *
 * The capability a binding serves is the reserved capability itself, never the producer's name: only the manifest
 * publication serves one, and only for itself. A caller that brings a narrowed grant — a plugin's rights, or an
 * external source's — is no host serving the catalogue, whatever identifier it is installed under: a plugin the
 * catalogue happens to name `manifest` writes no declaration, and the writer refuses it by capability.
 */
export async function startupBinding(tx: SqlExecutor, declared: GraphContract, producer: string, permissions?: WriteCapability['permissions'], operationUid?: string, firstAdmission?: GraphDrafts): Promise<{ contract: GraphContract; binding: WriteCapability }> {
  // Advisory locks serialize PostgreSQL transactions. Calls sharing one executor hold the same lock
  // and must also take turns discovering identities and binding the transaction's write capability.
  const previous = pendingBindings.get(tx) ?? Promise.resolve();
  const pending = previous.then(() => installStartupBinding(tx, declared, producer, permissions, operationUid, firstAdmission));
  const tail = pending.then(() => undefined, () => undefined);
  pendingBindings.set(tx, tail);
  try {
    return await pending;
  } finally {
    if (pendingBindings.get(tx) === tail) pendingBindings.delete(tx);
  }
}

async function installStartupBinding(tx: SqlExecutor, declared: GraphContract, producer: string, permissions?: WriteCapability['permissions'], operationUid?: string, firstAdmission?: GraphDrafts): Promise<{ contract: GraphContract; binding: WriteCapability }> {
  return await withSpan('graph.manifest-publication.startupBinding', { 'db.system': 'postgres' }, async () => {
    const prepared = preparePublicationContract(declared);
    const { contract } = prepared;
    const servedCapability = permissions === undefined && producer === MANIFEST_CAPABILITY ? MANIFEST_CAPABILITY : undefined;
    await acquireGraphWriteLock(tx);
    const hostPermissions: WriteCapability['permissions'] = [...contract.vertex, ...contract.edge].map(kind => ({ kind: kind.name, properties: ['*'], assert: true, retractOwn: true }));
    const remembered = await transactionMemoryIn(tx, installedBindings, () => new Map<string, InstalledBinding>());
    const key = JSON.stringify([producer, prepared.version, permissions ?? null]);
    const installed = remembered?.get(key);
    const metadata = { installation: JSON.stringify(['system-engine', producer]), version: runningVersion(), label: producer };
    if (installed !== undefined) {
      // What is remembered is what this process installed; verify in one indexed stamp query under the graph write lock
      // that watched kinds, plugin value tables, candidate subject edges, and temporal validity windows still hold.
      const metadataMatches = installed.installation === metadata.installation
        && installed.version === metadata.version
        && installed.label === metadata.label;
      let authorExistence = installed.authorExistence;
      let stands = false;
      let currentStamp: InstallationStamp | undefined;
      if (metadataMatches) {
        currentStamp = await readInstallationStamp(tx, installed.productId, installed.productUid, installed.sourceId, installed.sourceUid, installed.nextTransitionAt, installed.watchedSubjects);
        stands = sameInstallationStamp(installed.stamp, currentStamp);
      }
      const sameProductSet = currentStamp === undefined || (currentStamp.productOk && currentStamp.sourceOk && currentStamp.productMaxId === installed.stamp.productMaxId);
      if (!stands && sameProductSet) {
        const { product, plugin, candidateIds } = await readStartupInstallations(tx, contract, [{ id: installed.productId, uid: installed.productUid, key: {} }], producer, metadata.installation);
        stands = product !== undefined && product.activeSources.length > 0 && plugin?.uid === installed.sourceUid && plugin.activeSources.includes(installed.sourceUid)
          && Object.entries({ ...metadata, scope: installed.productUid }).every(([property, value]) => plugin.selectedAssertions.some(assertion => assertion.property === property && assertion.source === installed.sourceUid && assertion.value === value));
        if (stands) {
          authorExistence = startupAuthorExistence(plugin);
          const watchedSubjects = [...new Set([String(installed.productId), String(installed.sourceId), ...candidateIds])].sort(byCodePoint);
          const nextTransitionAt = await readNextTransitionAt(tx, watchedSubjects);
          const refreshedStamp = await readInstallationStamp(tx, installed.productId, installed.productUid, installed.sourceId, installed.sourceUid, nextTransitionAt, watchedSubjects);
          remembered!.set(key, { ...installed, ...metadata, authorExistence, watchedSubjects, nextTransitionAt, stamp: refreshedStamp });
        }
      }
      if (stands) {
        const binding: WriteCapability = { productUid: installed.productUid, sourceUid: installed.sourceUid, principalUid: installed.sourceUid, operationUid: operationUid ?? newUid(), context: 1, scope: installed.productUid, contractVersion: prepared.version, ...(servedCapability === undefined ? {} : { capability: servedCapability }), permissions: permissions ?? hostPermissions };
        // The first write can share the operation's admission when both use the same grant.
        const combined = operationUid === undefined && permissions === undefined ? firstAdmission : undefined;
        if (operationUid === undefined) {
          // The operation is the engine's own lineage: it is written under the host's rights, never a caller's narrower grant.
          bindWriteCapability(tx, { ...binding, permissions: hostPermissions });
          await publishStartupOperation(tx, contract, authorExistence, combined);
        }
        bindWriteCapability(tx, binding);
        if (firstAdmission !== undefined && combined === undefined) await publishGraphDrafts(tx, contract, firstAdmission);
        return { contract, binding };
      }
      remembered!.forget(key);
    }
    await tx.query('SELECT pg_advisory_xact_lock($1::bigint)', [739141]);
    const products = (await tx.query<InstallationIdentity>(
      "SELECT n.id,n.uid::text,n.key FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='system.product' AND n.context_id=1 ORDER BY n.uid")).rows;
    if (products.length > 1) throw new Error(`${import.meta.path}:153: installation has more than one product identity: ${products.map(product => product.uid).sort(byCodePoint).join(', ')}`);
    const productUid = products[0]?.uid ?? newUid();
    const installation = metadata.installation;
    const { product, plugin, candidateIds } = await readStartupInstallations(tx, contract, products, producer, installation);
    const sourceUid = plugin?.uid ?? newUid();
    const ownsOperation = operationUid === undefined;
    operationUid ??= newUid();
    const missing = [
      ...(products.length === 0 ? [['system.product', productUid] as const] : []),
      ...(plugin === undefined ? [['plugin', sourceUid] as const] : []),
      ...(ownsOperation ? [['system.operation', operationUid] as const] : []),
    ];
    for (const [kind, uid] of missing) await bootstrapWriteIdentity(tx, kind, uid, productUid);
    const made = missing.length === 0 ? [] : (await tx.query<{ id: string; uid: string }>('SELECT id::text,uid::text FROM node WHERE uid=ANY($1::uuid[])', [missing.map(([, uid]) => uid)])).rows;
    const ids = new Map([...products, ...made].map(row => [row.uid, String(row.id)]));
    if (plugin !== undefined) ids.set(plugin.uid, String(plugin.id));
    const binding: WriteCapability = { productUid, sourceUid, principalUid: sourceUid, operationUid, context: 1, scope: productUid, contractVersion: prepared.version, ...(servedCapability === undefined ? {} : { capability: servedCapability }), permissions: permissions ?? hostPermissions };
    bindWriteCapability(tx, { ...binding, permissions: hostPermissions });
    const assert = async (kind: string, uid: string, property: string, value: unknown): Promise<string> =>
      await writeAssertion(tx, contract, { sort: 'vertex', kind, subjectId: ids.get(uid)!, property, operation: 'assert', value });
    if ((product?.activeSources.length ?? 0) === 0) await assert('system.product', productUid, '$exists', true);
    let authorExistence = startupAuthorExistence(plugin);
    if (plugin === undefined) {
      const existsUid = await assert('plugin', sourceUid, '$exists', true);
      const existsRow = (await tx.query<{ valid_from: string; valid_to: string | null }>(
        'SELECT a.valid_from::text, a.valid_to::text FROM assertion a JOIN node n ON n.id=a.assertion_id WHERE n.uid=$1::uuid',
        [existsUid],
      )).rows[0];
      if (existsRow !== undefined) {
        authorExistence = {
          validFrom: existsRow.valid_from,
          ...(existsRow.valid_to === null ? {} : { validTo: existsRow.valid_to }),
        };
      }
    }
    if (ownsOperation) await publishStartupOperation(tx, contract, authorExistence);
    const changedMetadata = Object.entries({ installation, scope: productUid, version: metadata.version, label: producer })
      .filter(([property, value]) => !plugin?.selectedAssertions.some(assertion => assertion.property === property && assertion.source === sourceUid && assertion.value === value));
    if (changedMetadata.length) await writeAssertions(tx, contract, changedMetadata.map(([property, value]) => ({sort:'vertex',kind:'plugin',subjectId:ids.get(sourceUid)!,property,operation:'assert',value})));
    bindWriteCapability(tx, binding);
    if (remembered !== undefined) {
      const productId = Number(ids.get(productUid)!);
      const sourceId = Number(ids.get(sourceUid)!);
      const watchedSubjects = [...new Set([String(productId), String(sourceId), ...candidateIds])].sort(byCodePoint);
      const nextTransitionAt = product === undefined && candidateIds.length === 0 ? null : await readNextTransitionAt(tx, watchedSubjects);
      const stamp = await readInstallationStamp(tx, productId, productUid, sourceId, sourceUid, nextTransitionAt, watchedSubjects);
      remembered.set(key, { productId, productUid, sourceId, sourceUid, ...metadata, authorExistence, watchedSubjects, nextTransitionAt, stamp });
    }
    if (firstAdmission !== undefined) await publishGraphDrafts(tx, contract, firstAdmission);
    return { contract, binding };
  });
}

function startupAuthorExistence(plugin: AssertionRecord | undefined): { readonly validFrom: string; readonly validTo?: string } | undefined {
  const found = plugin?.selectedAssertions.find(assertion => assertion.property === '$exists' && assertion.value === true);
  if (found === undefined) return undefined;
  return { validFrom: found.validFrom, ...(found.validTo == null ? {} : { validTo: found.validTo }) };
}



/** Only trusted manifest/start code receives broad host permissions. */
export async function bindStartupWriter(tx: SqlExecutor, declared: GraphContract, producer: string): Promise<GraphContract> {
  return (await startupBinding(tx, declared, producer)).contract;
}



/** The publication watcher needs only local plugin paths, including during invalid edits. */
export function manifestWatchPluginPaths(folder: string): Set<string> {
  const read = readKinds(folder);
  return new Set(read.present ? [...(read.manifest.plugins?.values() ?? [])].flatMap(plugin => {
    if (plugin.path === undefined) return [];
    const path = relative(folder, resolve(folder, plugin.path)).replaceAll('\\', '/');
    return path.startsWith('../') || path === '..' ? [] : [path];
  }) : []);
}

/** Authors a language change and publishes its validated catalogue through the same graph writer. */
export async function publishCatalogueLanguage(owner: DatabaseOwner, folder: string, language: string): Promise<string | undefined> {
  const failure = writeCatalogueLanguage(folder, language);
  if (failure !== undefined) return failure;
  const validated = validateProductManifests(folder);
  if (!validated.ok) return validated.findings.map(finding => [finding.file, finding.line, finding.message].join(': ')).join('\n');
  if (validated.value === undefined) return join(folder, KINDS_FILE) + ':1: the product holds no catalogue to publish';
  await publishValidatedManifests(owner, validated.value);
  return undefined;
}

/** Uses the same kinds/workflows checks as a fill; every finding retains its full path and line. */
export function validateProductManifests(productFolder: string, files: KindsFileSource = workingTreeFiles(productFolder), commit?: string): ManifestValidation {
  const folder = resolve(productFolder);
  const read = readKindsFrom(files, folder);
  const publishedWorkflows = read.present ? read.manifest.workflows : undefined;
  const workflow = publishedWorkflows === undefined ? readWorkflowsFrom(files, folder)
    : { ...publishedWorkflows, present: true };
  const findings: Finding[] = read.present ? [...read.manifest.findings] : [];
  // The names the schema derives are the manifest check's too (decision 0036, section 1): a reserved name, or two
  // declarations that encode to one, refuse the manifest here and name both.
  if (read.present && read.manifest.findings.length === 0) {
    try {
      graphqlSchemaOf(publishedManifestOf(read.manifest));
    } catch (error) {
      if (!(error instanceof SchemaRefusal)) throw error;
      findings.push({ file: join(folder, KINDS_FILE), line: 1, message: error.message });
    }
  }
  if (read.present && findings.length === 0) {
    const installed = new Set(withAssertionContract(withManifestContract(graphContractOf(read.manifest))).vertex.map(kind => kind.name));
    for (const [name, kind] of read.manifest.kinds) for (const relation of kind.relations ?? []) {
      const target = relation.to.split(':')[0]!;
      if (!read.manifest.kinds.has(target) && !read.manifest.catalog?.kinds.has(target) && !installed.has(target)) {
        findings.push({ file: read.manifest.kindFiles?.get(name) ?? KINDS_FILE, line: relation.line,
          message: `relation ${relation.type} from ${name} names undeclared kind ${target}` });
      }
    }
  }
  // Workflows are checked even when no kinds file was written.
  for (const finding of workflow.findings) if (!findings.some((one) => one.file === finding.file && one.line === finding.line && one.message === finding.message)) findings.push(finding);
  for (const finding of pluginDeclarationFindings(files, folder, read.present ? read.manifest : undefined)) if (!findings.some((one) => one.message === finding.message)) findings.push(finding);
  // A template the tree lists but cannot be read is a finding of its own at its first line, beside the findings already
  // collected: reading the evidence would otherwise end the run with the runtime's report instead of this answer
  // (madarch-64o5.197).
  const templateSources: { name: string; body: string; path: string }[] = [];
  // The one discovery of a product's template files (ALX-2806, finding 3): the catalog check reads the same paths it
  // publishes, so a `.yml` file or one in a nested folder is found, named and checked by both.
  for (const { name, path } of templatePathsBelow(files.filesBelow(PRODUCT_TEMPLATES_FOLDER))) {
    const body = declarationText(files, path);
    if (body === undefined) { findings.push({ file: path, line: 1, message: 'the template file cannot be read' }); continue; }
    templateSources.push({ name, body, path });
  }
  const templatePaths = templateSources.map(template => template.path);
  for (const finding of findings) finding.file = isAbsolute(finding.file) ? finding.file : join(folder, finding.file);
  findings.sort((left, right) => byCodePoint(left.file, right.file) || left.line - right.line || byCodePoint(left.message, right.message));
  if (findings.length > 0) return { ok: false, findings, templatePaths };
  if (!read.present) return { ok: true, value: undefined };
  const workspace = declarationText(files, MANIFEST_FILE);
  const product = workspace === undefined ? undefined : productFromManifestText(folder, workspace);
  if (product !== undefined && !product.ok) return { ok: false, findings: [product], templatePaths };
  const stages = parseFillStageConfiguration(workspace, join(folder, MANIFEST_FILE));
  const home = homeKind(read.manifest);
  const productIdentity = product === undefined ? undefined : {
    ...product.product,
    repos: product.product.repos.map(({ url, ...binding }) => ({ ...binding, ...(url === undefined ? {} : { url: sanitizeRepositoryUrl(url) }) })),
  };
  const productHome = home === undefined || productIdentity === undefined ? undefined : productEntityOf(productIdentity, { home }, undefined);
  const manifest: KindsManifest = {
    ...read.manifest,
    ...(productIdentity === undefined ? {} : { productIdentity }),
    ...(productHome === undefined ? {} : { productHome }),
    ...(workflow.present ? { workflows: { file: workflow.file, workflows: workflow.workflows, findings: workflow.findings } } : {}),
    fill: { stages, firstFill: workflow.present ? firstFillOf(workflow) : engineFirstFillStages() },
  };
  const vertices: VertexDraft[] = [];
  const edges: EdgeDraft[] = [];
  const head = commit === undefined ? headCommitOf(folder) : { commit };
  if (head === undefined) return { ok: false, templatePaths, findings: [{ file: join(folder, '.git', 'HEAD'), line: 1, message: 'the product repository holds no commit: manifest opinions require its checkout commit' }] };
  const snapshots = new Map<string, VertexDraft>();
  const evidence = (path: string, line: number): import('./contract.js').EvidenceDraft[] => {
    const content = declarationContent(files, folder, path, line);
    const digest = sha256Hex(Buffer.from(content, 'utf8'));
    snapshots.set(digest, { kind: 'system.content-snapshot', key: { digest }, values: { content }, producer: 'manifest', producerVersion: '1' });
    return [{ target: { kind: 'system.content-snapshot', key: { digest } }, locator: { digest, lineStart: line, lineEnd: line } }];
  };
  const templateKind = productPageTemplate(manifest);
  const { nameField: nameRole, bodyField: bodyRole, pathField: pathRole } = templateKind;
  const templates: VertexDraft[] = templateSources.map(template => ({
    kind: templateKind.name, key: { [nameRole]: template.name },
    values: { [bodyRole]: template.body, ...(pathRole === undefined ? {} : { [pathRole]: template.path }) },
    evidence: evidence(template.path, 1), producer: 'manifest', producerVersion: '1',
  }));
  const add = (category: Parameters<typeof manifestDeclaration>[0], name: string, declaration: unknown, path: string, line: number): void => {
    vertices.push({ kind: manifestDeclaration(category).name, key: { name }, values: { declaration: JSON.stringify(encode(declaration)) },
      evidence: evidence(path, line), producer: 'manifest', producerVersion: '1' });
  };
  const addEdge = (edgeKind: string, from: string, to: string, declaration: unknown, path: string, line: number, relation?: string): void => {
    edges.push({ kind: edgeKind, from: { kind: 'manifest.kind', key: { name: from } }, to: { kind: 'manifest.kind', key: { name: to } },
      ...(relation === undefined ? {} : { discriminator: relation }),
      values: { declaration: JSON.stringify(encode(declaration)), ...(relation === undefined ? {} : { relation }) },
      evidence: evidence(path, line), producer: 'manifest', producerVersion: '1' });
  };
  // A declared prerequisite may name a protected engine kind the product does not declare (decision 0039 item 9): the
  // manifest gives it the same kind vertex a relation's protected endpoint gets, taken from the installed contract.
  const installedKind = (name: string): import('./contract.js').VertexContract | undefined =>
    withAssertionContract(withManifestContract(graphContractOf(manifest))).vertex.find((vertex) => vertex.name === name);
  const ensureKindVertex = (name: string, path: string, line: number): void => {
    if (manifest.kinds.has(name) || (manifest.catalog?.kinds.has(name) ?? false)) return;
    if (vertices.some((vertex) => vertex.kind === 'manifest.kind' && vertex.key['name'] === name)) return;
    const installed = installedKind(name);
    if (installed === undefined) throw new Error(`${import.meta.path}:${line}: depends-on names undeclared kind ${name}`);
    add('kind', name, { contract: installed, protected: true, taken: false, plugins: [] }, path, line);
  };
  add('catalogue', 'product', manifest, KINDS_FILE, 1);
  // The plugins whose contract declares a kind's vertices: the catalogue entity says what fills it.
  const pluginsOf = (name: string): string[] => [...(manifest.plugins?.values() ?? [])]
    .filter((plugin) => (plugin.contract?.vertices ?? []).some((vertex) => vertex.kind === name))
    .map((plugin) => plugin.id);
  for (const [name, kind] of manifest.kinds) {
    const path = manifest.kindFiles?.get(name) ?? KINDS_FILE;
    add('kind', name, { ...kind, ...(manifest.catalog?.kinds.get(name) === undefined ? {} : { catalog: manifest.catalog.kinds.get(name) }), taken: true, plugins: pluginsOf(name) }, path, kind.line);
    for (const field of kind.fields ?? []) add('field', JSON.stringify([name, field.name]), { kind: name, ...field }, path, field.line ?? kind.line);
    for (const [index, relation] of (kind.relations ?? []).entries()) {
      add('relation', JSON.stringify([name, index]), { from: name, ...relation }, path, relation.line);
      ensureKindVertex(relation.to.split(':')[0]!, path, relation.line);
      addEdge(MANIFEST_RELATION_EDGE, name, relation.to.split(':')[0]!, { from: name, ...relation }, path, relation.line, relation.type);
    }
    for (const dependency of kind.derivesFrom ?? []) { ensureKindVertex(dependency, path, kind.line); addEdge(MANIFEST_DEPENDS_ON, name, dependency, { from: name, to: dependency, via: 'derives-from' }, path, kind.line); }
  }
  for (const [name, kind] of manifest.catalog?.kinds ?? []) if (!manifest.kinds.has(name)) {
    const path = manifest.kindFiles?.get(name) ?? KINDS_FILE;
    add('kind', name, { catalog: kind, derivesFrom: kind.derivesFrom, taken: false, plugins: [] }, path, kind.line);
    for (const dependency of kind.derivesFrom ?? []) { ensureKindVertex(dependency, path, kind.line); addEdge(MANIFEST_DEPENDS_ON, name, dependency, { from: name, to: dependency, via: 'derives-from' }, path, kind.line); }
  }
  for (const [name, edge] of manifest.edges ?? []) {
    add('relation', JSON.stringify(['edge', name]), edge, KINDS_FILE, edge.line);
    const declaration = JSON.stringify(encode(edge));
    const declaredEvidence = evidence(KINDS_FILE, edge.line);
    // A wildcard permits endpoints; it does not declare a relationship between every pair of kinds.
    // Its complete declaration remains a catalogue relation, without invented concrete links.
    for (const from of edge.from) for (const to of edge.to) {
      if (from !== 'any' && to !== 'any') {
        for (const endpoint of [from, to]) if (!vertices.some(vertex => vertex.kind === 'manifest.kind' && vertex.key['name'] === endpoint)) {
          const installed = withAssertionContract(withManifestContract(graphContractOf(manifest))).vertex.find(vertex => vertex.name === endpoint);
          if (installed === undefined) throw new Error(`${import.meta.path}:166: relation ${name} has undeclared endpoint ${endpoint}`);
          add('kind', endpoint, { contract: installed, protected: true, taken: false, plugins: [] }, KINDS_FILE, edge.line);
        }
        edges.push({ kind: MANIFEST_RELATION_EDGE, from: { kind: 'manifest.kind', key: { name: from } }, to: { kind: 'manifest.kind', key: { name: to } },
          discriminator: name, values: { declaration, relation: name },
          evidence: declaredEvidence, producer: 'manifest', producerVersion: '1' });
      }
    }
  }
  for (const [name, entry] of manifest.workflows?.workflows ?? []) {
    add('workflow', name, entry, WORKFLOWS_FILE, entry.line);
    const stageKind = manifestDeclaration('workflow-stage');
    for (const [position, stage] of entry.stages.entries()) vertices.push({
      kind: stageKind.name, key: { name: stage },
      keyEdges: { [stageKind.keyEdges![0]!.role]: { kind: manifestDeclaration('workflow').name, key: { name } } },
      values: { position, declaration: JSON.stringify(encode({ name: stage, position })) },
      evidence: evidence(WORKFLOWS_FILE, entry.stageLines.get(stage) ?? entry.line), producer: 'manifest', producerVersion: '1',
    });
    // Dependencies are the same derivation a fill plans, not an order guessed by the reader.
    const graph = workflowDependenciesOf(entry.stages);
    for (const edge of graph) add('dependency', JSON.stringify(['workflow', name, edge.from, edge.to, edge.via]), { workflow: name, ...edge }, WORKFLOWS_FILE, entry.stageLines.get(edge.to) ?? entry.line);
  }
  vertices.sort((left, right) => byCodePoint(left.kind, right.kind) || byCodePoint(canonicalJson([left.keyEdges ?? {}, left.key]), canonicalJson([right.keyEdges ?? {}, right.key])));
  const projectedEdges = new Map<string, EdgeDraft[]>();
  for (const edge of edges) {
    const key = JSON.stringify([edge.kind, edge.from.key, edge.to.key, edge.discriminator ?? '']);
    const held = projectedEdges.get(key) ?? [];
    held.push(edge);
    projectedEdges.set(key, held);
  }
  const combinedEdges = [...projectedEdges.values()].map((held): EdgeDraft => held.length === 1 ? held[0]! : {
    ...held[0]!, values: { ...held[0]!.values, declaration: JSON.stringify({ relations: held.map((one) => JSON.parse(String(one.values!['declaration']))) }) },
    evidence: held.flatMap((one) => one.evidence ?? []),
  });
  const starterValues: VertexDraft[] = [];
  // The kinds that hold value sets are the manifest's own declaration, never a name this engine knows: a product may
  // rename them and keep publishing its sets.
  const setKind = [...manifest.kinds.values()].find((kind) => kind.referenceSet !== undefined);
  const entryKind = [...manifest.kinds.values()].find((kind) => kind.referenceSetEntry !== undefined);
  if (setKind?.referenceSet !== undefined && entryKind?.referenceSetEntry !== undefined) {
    const setRoles = setKind.referenceSet!;
    const entryRoles = entryKind.referenceSetEntry!;
    const roleValue = (roles: Readonly<Record<string, string>>, role: string, value: string | number | undefined): Record<string, string | number> => value === undefined || roles[role] === undefined ? {} : { [roles[role]!]: value };
    const evidenceAt = (line: number): import('./contract.js').EvidenceDraft[] => evidence(KINDS_FILE, line);
    for (const [name, set] of manifest.values ?? []) {
      starterValues.push({
        kind: setKind.name,
        key: { [setRoles['name']!]: name },
        values: {
          ...roleValue(setRoles, 'label-en', set.labels['en']),
          ...roleValue(setRoles, 'label-ru', set.labels['ru']),
          ...roleValue(setRoles, 'description', set.description),
          ...roleValue(setRoles, 'order', set.order),
        },
        evidence: evidenceAt(set.line), producer: 'manifest', producerVersion: '1',
      });
      for (const entry of set.entries) {
        starterValues.push({
          kind: entryKind.name,
          keyEdges: { [entryRoles['set']!]: { kind: setKind.name, key: { [setRoles['name']!]: name } } },
          key: {
            [entryRoles['value']!]: entry.value,
          },
          values: {
            ...roleValue(entryRoles, 'label-en', entry.labels['en']),
            ...roleValue(entryRoles, 'label-ru', entry.labels['ru']),
            ...roleValue(entryRoles, 'description', entry.description),
            ...roleValue(entryRoles, 'order', entry.order),
          },
          evidence: evidenceAt(entry.line), producer: 'manifest', producerVersion: '1',
        });
      }
    }
  }
  return { ok: true, value: { folder, manifest, vertices, edges: combinedEdges, starterValues, templates, templatePaths, snapshots: [...snapshots.values()] } };
}


/** A borrowed view whose transactions share one cancellation lifetime; it never owns the pool. */
export function publicationDatabaseOwner(owner: DatabaseOwner, signal: AbortSignal): DatabaseOwner {
  return {
    location: owner.location,
    ready: owner.ready,
    allowConcurrentSnapshots: owner.allowConcurrentSnapshots,
    hasVector: owner.hasVector,
    transaction: (kind, work, options) => owner.transaction(kind, work, { signal: options?.signal === undefined ? signal : AbortSignal.any([signal, options.signal]) }),
    run: owner.run.bind(owner),
    exec: owner.exec.bind(owner),
    onClose: owner.onClose.bind(owner),
    close: owner.close.bind(owner),
  };
}

/**
 * One transaction closes removed declarations and states the entire valid catalogue atomically; the product's own page
 * is stated beside it, when the product's files name one and the graph holds none (the home page opens on the product).
 */
/** Exact content attached to the selected published declaration, rather than the checkout's bytes. */
export async function publishedSourceText(tx: SqlExecutor, manifest: KindsManifest, path: string): Promise<string | undefined> {
  const template = productPageTemplate(manifest);
  const contract = withAssertionContract(withManifestContract(graphContractOf(manifest)));
  const declaration = path === KINDS_FILE ? { kind: 'manifest.catalogue', name: 'product', field: 'declaration' }
    : path === WORKFLOWS_FILE ? { kind: 'manifest.workflow', field: 'declaration' }
    : [...manifest.kindFiles ?? []].filter(([, file]) => file === path).sort(([a], [b]) => byCodePoint(a, b)).map(([name]) => ({ kind: 'manifest.kind', name, field: 'declaration' }))[0];
  const rows = declaration === undefined
    ? path.startsWith('templates/') && template.pathField !== undefined
      ? (await readKindAssertions(tx, 'vertex', template.name, [template.bodyField, template.pathField], { contract })).filter(row => row.values[template.pathField!] === path)
      : []
    : (await readKindAssertions(tx, 'vertex', declaration.kind, [declaration.field], { contract })).filter(row => declaration.name === undefined || row.key.name === declaration.name);
  const targets = [...new Set(rows.flatMap(row => row.selectedAssertions.filter(assertion => assertion.property === (declaration?.field ?? template.bodyField))
    .flatMap(assertion => assertion.evidenceAttachments.filter(attachment => typeof attachment.key.digest === 'string').map(attachment => attachment.targetUid))))];
  if (targets.length !== 1) return undefined;
  const [snapshot] = await readKindAssertions(tx, 'vertex', 'system.content-snapshot', ['content'], { contract, subjectUids: targets });
  return typeof snapshot?.values.content === 'string' ? snapshot.values.content : undefined;
}

/**
 * The evidence schema a contract declares for its immutable kinds: the fields and algorithm every stored resolution's proof
 * is judged with. A publication that changes any of them leaves the proof of the resolutions that cite those kinds
 * unproven, and the evidence they cite is a retained vertex outside the publication's own operation (madarch-47vw.8).
 */
function evidenceSchema(contract: GraphContract | undefined): string {
  if (contract === undefined) return canonicalJson(null);
  return canonicalJson(contract.vertex.filter(kind => kind.evidence !== undefined)
    .sort((left, right) => byCodePoint(left.name, right.name))
    .map(kind => [kind.name, kind.evidence!.immutable, kind.evidence!.digestField ?? null, kind.evidence!.contentField ?? null, kind.evidence!.digestAlgorithm ?? null]));
}

/** All semantic inputs to publication; evidence for the page comes from catalogue snapshots, not entity.evidence. */
export function publicationFingerprint(validated: ValidatedManifests, contract: GraphContract,
  entity: Pick<import('../product/manifest.js').ProductEntity, 'kind' | 'key' | 'values'> | null,
  revision = PUBLICATION_REVISION, version = runningVersion()): string {
  // Arrays retain declared order: evidence indices and workflow positions carry meaning.
  return sha256Hex(new TextEncoder().encode(canonicalJson(encode({
    snapshots: validated.snapshots, vertices: validated.vertices, edges: validated.edges,
    starterValues: validated.starterValues, templates: validated.templates, contract: graphContractVersion(contract), revision, version,
    entity: entity === null ? null : { kind: entity.kind, key: entity.key, values: entity.values },
  }))));
}

export async function publishValidatedManifests(owner: DatabaseOwner, validated: ValidatedManifests, authored?: GraphContract, signal?: AbortSignal, beforePublication?: (tx: SqlExecutor) => Promise<void>): Promise<number> {
  signal?.throwIfAborted();
  const publishing = signal === undefined ? owner : publicationDatabaseOwner(owner, signal);
  const contract = publicationContractOf(validated.manifest, authored);
  const entity = validated.manifest.productHome;
  const fingerprint = publicationFingerprint(validated, contract, entity ?? null);
  const written = await publishing.transaction('write', async tx => {
    await acquireGraphWriteLock(tx);
    await beforePublication?.(tx);
    if (await readPublicationFingerprint(tx) === fingerprint) return 0;
    // One publication is one operation: every assertion it writes is attributed to it, so the dispute reconciliation
    // it ends with reads the slots this publication wrote and no other writer's (madarch-47vw.8).
    const { binding } = await startupBinding(tx, contract, 'manifest');
    const declarations = await publishDeclarations(tx, validated, contract, signal, binding.operationUid);
    signal?.throwIfAborted();
    await writeProductEntity(tx, entity);
    signal?.throwIfAborted();
    const { contract: publicationContract } = await startupBinding(tx, contract, 'manifest', undefined, binding.operationUid);
    const catalogue = validated.vertices.find(draft => draft.kind === 'manifest.catalogue' && draft.key['name'] === 'product');
    if (catalogue === undefined) throw new Error(`${import.meta.path}:327: publication requires the product catalogue`);
    await publishGraphDrafts(tx, publicationContract, { vertices: [{ ...catalogue,
      values: { publication_fingerprint: fingerprint }, selectedFields: ['publication_fingerprint'],
    }], removals: [] }, 1, { author: 'manifest' });
    await withSpan('graph.manifest.constraints',{},async()=>await tx.query('SET CONSTRAINTS ALL IMMEDIATE'));
    signal?.throwIfAborted();
    return declarations + 1;
  });
  signal?.throwIfAborted();
  return written;
}

/** The phase of the caller's publication transaction; the operation is the caller's, so its own writes are one set. */
async function publishDeclarations(tx: SqlExecutor, validated: ValidatedManifests, authored?: GraphContract, signal?: AbortSignal, operationUid?: string): Promise<number> {
  return await withSpan('manifest.publishDeclarations', {}, async () => {
    const contract = publicationContractOf(validated.manifest, authored);
    // Read before this phase writes: the evidence-support binding and the evidence kinds' own schema decide every stored
    // resolution's proof, so a publication that changes either is one that must revalidate the store whole.
    const previous = await readPublishedManifest(tx, await publicationReadSelector(tx, contract));
    for (const edge of previous?.edges?.values() ?? []) {
      if (edge.behaviour === undefined) continue;
      const next = validated.manifest.edges?.get(edge.name);
      const exact = next?.behaviour === edge.behaviour;
      const stronger = edge.behaviour === 'acyclic' && next?.behaviour === 'hierarchy';
      if (!exact && !stronger) {
        throw new Error(`${validated.manifest.file}:${next?.line ?? 1}: edge "${edge.name}": cannot remove its installed ${edge.behaviour} behaviour`);
      }
    }
    const previouslySupported = canonicalJson(evidenceSupportRoles(previous?.semanticBindings) ?? null);
    const previouslyEvidenced = evidenceSchema(previous === undefined ? undefined : publicationContractOf(previous));
    const { contract: publicationContract, binding } = await startupBinding(tx, contract, 'manifest', undefined, operationUid);
    const identity = (draft: Pick<VertexDraft, 'kind' | 'key' | 'keyEdges'>): string => canonicalJson([draft.kind, draft.key, draft.keyEdges ?? {}]);
    // Only valid between writer calls: a publication can create, retract or revive these endpoints.
    const resolvedRefs = new Map<string, { id: string; uid: string }>();
    const prefetchRefs = async (refs: readonly import('./contract.js').EntityRefDraft[]): Promise<void> => {
      const missing = new Map(refs.filter(ref => !resolvedRefs.has(canonicalJson(ref))).map(ref => [canonicalJson(ref), ref]));
      const keys = [...missing.keys()];
      const resolved = await resolveEntityRefs(tx, publicationContract, [...missing.values()]);
      keys.forEach((key, index) => resolvedRefs.set(key, resolved[index]!));
    };
    const resolveRef = (ref: import('./contract.js').EntityRefDraft): { id: string; uid: string } => {
      const resolved = resolvedRefs.get(canonicalJson(ref));
      if (resolved === undefined) throw new Error(`${import.meta.path}: missing prefetched publication reference`);
      return resolved;
    };
    const publish: typeof publishGraphDrafts = async (...args) => {
      try { return await publishGraphDrafts(...args); } finally { resolvedRefs.clear(); }
    };
    const evidenceRefs = (drafts: readonly (VertexDraft | EdgeDraft)[]) => drafts.flatMap(draft => (draft.evidence ?? []).map(evidence => evidence.target));
    const readPhase = async (sort: 'vertex' | 'edge', kinds: readonly string[], drafts: readonly (VertexDraft | EdgeDraft)[]): Promise<Map<string, AssertionRecord[]>> => {
      const fields = new Map(kinds.map(kind => [kind, new Set<string>()]));
      for (const draft of drafts) {
        const held = fields.get(draft.kind) ?? new Set<string>();
        for (const field of Object.keys(draft.values ?? {})) held.add(field);
        fields.set(draft.kind, held);
      }
      const requests = [...fields].map(([kind, fields]) => ({ sort, kind, fields: [...fields] }));
      const records = await readKindsAssertions(tx, requests, await publicationReadSelector(tx, publicationContract));
      return new Map(requests.map((request, index) => [request.kind, records[index]!]));
    };
    const snapshots = await readPhase('vertex', [...new Set(validated.snapshots.map(draft => draft.kind))], validated.snapshots);
    const missingSnapshots = validated.snapshots.filter(draft => {
      const row = snapshots.get(draft.kind)?.find(row => canonicalJson(row.key) === canonicalJson(draft.key));
      return row === undefined || !row.activeSources.includes(binding.sourceUid) ||
        Object.entries(draft.values ?? {}).some(([property, value]) => !row.selectedAssertions.some(assertion => assertion.property === property && assertion.source === binding.sourceUid && canonicalJson(assertion.value) === canonicalJson(value)));
    });
    await publish(tx, publicationContract, { vertices: missingSnapshots, removals: [] });
    const vertexRecords = await readPhase('vertex', MANIFEST_CONTRACT.vertex.map(kind => kind.name), validated.vertices);
    const held = new Map<string, VertexRemovalDraft>();
    const holdRecords = async (kinds: readonly import('./contract.js').VertexContract[], records: Map<string, AssertionRecord[]>): Promise<void> => {
      for (const kind of kinds) for (const row of records.get(kind.name) ?? []) {
        const keyEdges: Record<string, import('./contract.js').EntityRefDraft> = {};
        for (const role of kind.keyEdges ?? []) {
          const [subject, parent] = role.direction === 'from' ? ['from_node', 'to_node'] : ['to_node', 'from_node'];
          const parents = await tx.query<{ kind: string; key: Record<string, import('./contract.js').KeyValueDraft> }>(`SELECT pk.name AS kind,p.key FROM edge e JOIN entity ek ON ek.id=e.entity_id JOIN node p ON p.id=e.${parent} JOIN entity pk ON pk.id=p.entity_id WHERE e.${subject}=$1 AND ek.name=$2`, [row.id, role.edge]);
          if (parents.rows.length !== 1) throw new Error(`${import.meta.path}:405: ${kind.name} ${row.uid} requires exactly one parent for ${role.role}`);
          keyEdges[role.role] = { kind: parents.rows[0]!.kind, key: parents.rows[0]!.key };
        }
        const draft = { kind: kind.name, key: row.key as Record<string, import('./contract.js').KeyValueDraft>, ...(kind.keyEdges?.length ? { keyEdges } : {}), uid: row.uid, producer: 'manifest' };
        held.set(identity(draft), draft);
      }
    };
    await holdRecords(MANIFEST_CONTRACT.vertex, vertexRecords);
    const wanted = new Set(validated.vertices.map(identity));
    const removals = [...held].filter(([key]) => !wanted.has(key)).map(([, draft]) => draft)
      .sort((left, right) => Number(right.keyEdges !== undefined) - Number(left.keyEdges !== undefined) || byCodePoint(identity(left), identity(right)));
    const matchingRecord = (draft: VertexDraft | EdgeDraft, rows: readonly AssertionRecord[]): AssertionRecord | undefined => {
      if (rows.length === 0) return undefined;
      let record: import('./records.js').AssertionRecord | undefined;
      if ('key' in draft) {
        const prior = held.get(identity(draft));
        if (prior !== undefined) record = rows.find(row => row.uid === prior.uid);
        // Every key-edge kind in this phase is indexed by its existing key and parent identity.
        // A missing draft is new, not an endpoint that can already be resolved.
        else if (draft.keyEdges === undefined) record = rows.find(row => canonicalJson(row.key) === canonicalJson(draft.key));
      }
      else {
        const from = resolveRef(draft.from);
        const to = resolveRef(draft.to);
        record = rows.find(row => String(row.from) === String(from.id) && String(row.to) === String(to.id) && (row.discriminator ?? '') === (draft.discriminator ?? ''));
      }
      return record;
    };
    const prefetchEvidence = async (drafts: readonly (VertexDraft | EdgeDraft)[], records: Map<string, AssertionRecord[]>): Promise<void> => {
      await prefetchRefs(evidenceRefs(drafts.filter(draft => matchingRecord(draft, records.get(draft.kind)!)?.activeSources.includes(binding.sourceUid))));
    };
    const unchanged = async (draft: VertexDraft | EdgeDraft, rows: readonly AssertionRecord[]): Promise<boolean> => {
      signal?.throwIfAborted();
      const record = matchingRecord(draft, rows);
      if (record === undefined || !record.activeSources.includes(binding.sourceUid)) return false;
      const expectedEvidence: string[] = [];
      for (const [index, evidence] of (draft.evidence ?? []).entries()) {
        const target = resolveRef(evidence.target);
        expectedEvidence.push(JSON.stringify([target.uid, { index, relation: evidence.relation ?? 'supports', locator: evidence.locator ?? {} }]));
      }
      for (const [property, value] of Object.entries({ '$exists': true, ...draft.values })) {
        const selected = record.selectedAssertions.find(assertion => assertion.property === property && assertion.source === binding.sourceUid);
        if (selected === undefined || JSON.stringify(selected.value) !== JSON.stringify(value)) return false;
        // Reused assertions retain historical evidence; this pass only requires its own attachments.
        const attached = new Set(selected.evidenceAttachments.map(evidence => canonicalJson([evidence.targetUid, JSON.parse(evidence.locator)])));
        if (expectedEvidence.some(value => !attached.has(canonicalJson(JSON.parse(value))))) return false;
      }
      return true;
    };
    await prefetchEvidence(validated.vertices, vertexRecords);
    const vertices: VertexDraft[] = [];
    for (const draft of validated.vertices) if (!await unchanged(draft, vertexRecords.get(draft.kind)!)) vertices.push(draft);
    let written = await publish(tx, publicationContract, { vertices, removals }, 1, { author: 'manifest' });
    const edgeRecords = await readPhase('edge', MANIFEST_CONTRACT.edge.map(kind => kind.name), validated.edges);
    await prefetchRefs(validated.edges.filter(draft => edgeRecords.get(draft.kind)!.length > 0).flatMap(draft => [draft.from, draft.to]));
    await prefetchEvidence(validated.edges, edgeRecords);
    const edges: EdgeDraft[] = [];
    for (const draft of validated.edges) if (!await unchanged(draft, edgeRecords.get(draft.kind)!)) edges.push(draft);
    const wantedEdges = new Set(validated.edges.map(e => JSON.stringify([e.kind,e.from.key,e.to.key,e.discriminator ?? ''])));
    const edgeRemovals: EdgeRemovalDraft[] = [];
    const removableKinds = MANIFEST_CONTRACT.edge.filter(kind => !MANIFEST_CONTRACT.vertex.some(vertex => vertex.keyEdges?.some(role => role.edge === kind.name)));
    const edgeIds = removableKinds.flatMap(kind => edgeRecords.get(kind.name)!.map(record => record.id));
    const edgeEnds = edgeIds.length === 0 ? [] : (await tx.query<{ id: string; from_key: Record<string,string>; to_key: Record<string,string> }>(
      'SELECT e.id::text AS id,f.key AS from_key,t.key AS to_key FROM edge e JOIN node f ON f.id=e.from_node JOIN node t ON t.id=e.to_node WHERE e.id=ANY($1::bigint[])', [edgeIds])).rows;
    const endsById = new Map(edgeEnds.map(row => [row.id, row]));
    for (const kind of removableKinds) {
      const records = edgeRecords.get(kind.name)!;
      for (const record of records) {
        const one=endsById.get(String(record.id))!;
        if (!wantedEdges.has(JSON.stringify([kind.name,one.from_key,one.to_key,record.discriminator ?? '']))) edgeRemovals.push({kind:kind.name,from:{kind:'manifest.kind',key:one.from_key},to:{kind:'manifest.kind',key:one.to_key},discriminator:record.discriminator,producer:'manifest'});
      }
    }
    written += await publish(tx, publicationContract, { vertices: [], edges, removals: [], edgeRemovals }, 1, { author: 'manifest' });
    const valueKinds = new Set(validated.starterValues.map((draft) => draft.kind));
    if (valueKinds.size > 0) {
      const records = await readPhase('vertex', [...valueKinds], validated.starterValues);
      await holdRecords(publicationContract.vertex.filter(kind => valueKinds.has(kind.name)), records);
      await prefetchEvidence(validated.starterValues, records);
      const changed: VertexDraft[] = [];
      for (const draft of validated.starterValues) if (!await unchanged(draft, records.get(draft.kind)!)) changed.push(draft);
      written += await publish(tx, publicationContract, { vertices: changed, edges: [], removals: [] }, 1, { author: 'manifest' });
    }
    const { name: kindName, nameField: nameRole } = productPageTemplate(validated.manifest);
    const currentTemplates = await readKindAssertions(tx, 'vertex', kindName, [], await publicationReadSelector(tx, publicationContract));
    const wantedTemplates = new Set(validated.templates.map(draft => String(draft.key[nameRole])));
    const removedTemplates: VertexRemovalDraft[] = currentTemplates.filter(row => !wantedTemplates.has(String(row.key[nameRole]))).map(row => ({
      kind: kindName, key: row.key as VertexRemovalDraft['key'], producer: 'manifest',
    }));
    written += await publish(tx, publicationContract, { vertices: validated.templates, removals: removedTemplates }, 1, { author: 'manifest' });
    // Publication writes its own declarations and the values and templates the manifest names, so the disputes it can
    // disturb are those of the slots it wrote: the same affected-slot reconciliation every other writer runs. The global
    // inputs are the evidence-support binding and the evidence schema, so a publication that changes either revalidates
    // the store whole, in bounded batches (madarch-47vw.8).
    await reconcileDisputes(tx, publicationContract);
    const changedSupport = canonicalJson(evidenceSupportRoles(validated.manifest.semanticBindings) ?? null) !== previouslySupported;
    // A store with no published manifest declared no evidence kind, so nothing there is judged by a schema this
    // publication changes; the first publication is not a schema change.
    const changedEvidence = previous !== undefined && evidenceSchema(publicationContract) !== previouslyEvidenced;
    if (changedSupport || changedEvidence) await reconcileDisputes(tx, publicationContract, 'all');
    return written;
  });
}


/** The PostgreSQL instant and fingerprint identify the catalogue a fill press accepted. */
export interface PublishedManifestPoint {
  readonly revision: string;
  readonly at: string;
  readonly recordedThrough: Readonly<Record<number, string>>;
}

/** Captures the exact transaction timestamp used by the default published read. */
export async function publishedManifestInstant(tx: SqlExecutor): Promise<string> {
  const { rows } = await withSpan('graph.manifest.readInstant', {}, () => tx.query<{ at: string }>('SELECT transaction_timestamp()::text AS at'));
  return rows[0]!.at;
}

/** Reads the catalogue published now or the exact publication selected by a fill press. */
export async function readPublishedManifest(source: SqlExecutor | Pick<DatabaseOwner, 'transaction'>, selector: import('./records.js').AssertionRecordSelector | PublishedManifestPoint = {}): Promise<KindsManifest | undefined> {
  const read = async (tx: SqlExecutor) => {
    if (!('revision' in selector)) return (await readPublishedManifestWithRevision(tx, selector))?.manifest;
    const held = await readPublishedManifestWithRevision(tx, {
      validAt: selector.at, recordedAt: selector.at, contextRecordedThrough: selector.recordedThrough,
      contexts: Object.keys(selector.recordedThrough).map(Number),
    });
    if (held?.revision !== selector.revision) {
      throw new Error('The catalogue revision accepted for this fill is no longer available: ' + selector.revision);
    }
    return held.manifest;
  };
  return 'transaction' in source ? await source.transaction(SQL_TRANSACTION_KINDS.snapshot, read) : await read(source);
}

/**
 * The published manifest beside the revision its publication stands at (ALX-2181): the store's own publication
 * fingerprint when the catalogue carries one, and otherwise a digest of the declaration as the row holds it. Both are
 * read in the caller's one snapshot, so the revision and the manifest it names are the same publication: a schema cached
 * under this revision is the schema of exactly this manifest, and a page that reads its facts in the same snapshot reads
 * them against the schema that published them.
 *
 * The revision never moves on a fact: it names the catalogue's publication, and `fingerprint` says whether it covers the
 * whole published catalogue (declarations and templates) or only the declaration.
 */
export async function readPublishedManifestWithRevision(tx: SqlExecutor, selector: import('./records.js').AssertionRecordSelector = {}, cached?: Map<string, KindsManifest>): Promise<{ manifest: KindsManifest; revision: string; fingerprint: boolean; recordedThrough: Readonly<Record<number, string>> } | undefined> {
  return await withSpan('manifest.readPublished', {}, async () => {
    const rows = await readKindAssertions(tx, 'vertex', 'manifest.catalogue', ['declaration', 'publication_fingerprint'], selector);
    const row = rows.find(one => one.key['name'] === 'product');
    const value = row?.values['declaration'];
    if (value === undefined) return undefined;
    const text = String(value);
    const fingerprint = row?.values['publication_fingerprint'];
    const manifest = (typeof fingerprint === 'string' ? cached?.get(fingerprint) : undefined) ?? decode(JSON.parse(text)) as KindsManifest;
    const recordedThrough: Record<number, string> = {};
    for (const { context, property, recordedSequence } of row!.selectedAssertions) {
      if (property !== 'declaration' && property !== 'publication_fingerprint') continue;
      const held = recordedThrough[context];
      if (held === undefined || BigInt(held) < recordedSequence) recordedThrough[context] = String(recordedSequence);
    }
    if (cached !== undefined && typeof fingerprint === 'string' && fingerprint !== '') {
      cached.set(fingerprint, manifest);
      if (cached.size > 4) cached.delete(cached.keys().next().value!);
    }
    return typeof fingerprint === 'string' && fingerprint !== ''
      ? { manifest, revision: fingerprint, fingerprint: true, recordedThrough }
      : { manifest, revision: sha256Hex(new TextEncoder().encode(text)), fingerprint: false, recordedThrough };
  });
}
