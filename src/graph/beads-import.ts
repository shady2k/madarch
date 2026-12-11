import { withSavepoint, type DatabaseOwner, type OuterTransaction } from '../adapters/database-owner.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { byCodePoint } from '../model/order.js';
import { withSpan } from '../obs/trace.js';
import { beadsMappedFields, type BeadsLine, type BeadsTask } from '../product/beads-export.js';
import { isPersonAuthored, type KindsManifest, type SourceMapping } from '../product/manifest/kinds.js';
import { AuthoredRefusal } from './authored.js';
import type { EdgeDraft, EntityRefDraft, KeyValueDraft, VertexDraft } from './contract.js';
import { requestBytes } from './person-request.js';
import { activateGraphProducer, producerIdentityOf, type ProducerBinding } from './producer-binding.js';
import { readKindsAssertions, type AssertionRecord, type AssertionRecordRequest } from './records.js';
import { newUid, randomBirthUid } from './uid.js';
import { workComment } from './work-queue.js';
import { acquireGraphWriteLock, bindWriteCapability, canonicalJson, publishGraphDrafts, writeAssertion } from './write.js';

function count() {
  return { inFile: 0, inStore: 0, skipped: 0, unmapped: 0, created: 0, updated: 0 };
}
type Count = ReturnType<typeof count>;
type Link = Omit<EdgeDraft, 'producer' | 'producerVersion'>;
type Vertex = Omit<VertexDraft, 'producer' | 'producerVersion'>;
type Entity = { ref: EntityRefDraft; values: Record<string, unknown> };
type RecordDraft = {
  line: number;
  label: string;
  counts: Count;
  vertices: Vertex[];
  edges: Link[];
  expectedEdges: Link[];
  entity?: Entity;
  change?: 'created' | 'updated';
  words?: string;
};
const BATCH_SIZE = 128;
const edgeKey = (kind: string, from: number, to: number) => canonicalJson([kind, from, to]);

class Unmapped extends Error {}

function taskValues(mapping: SourceMapping, task: BeadsTask): Record<string, unknown> {
  return Object.fromEntries(Object.entries(mapping.fields).map(([slot, field]) => {
    if (!Object.hasOwn(task, slot)) {
      throw new Unmapped(`source field ${JSON.stringify(slot)} is unavailable`);
    }
    const value = task[slot as keyof BeadsTask] ?? null;
    const table = mapping.values.get(field);
    if (table === undefined) return [field, value];
    if (!Object.hasOwn(table, String(value))) throw new Unmapped(`${slot} ${JSON.stringify(value)} has no declared mapping`);
    return [field, table[String(value)]];
  }));
}

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Plan on a snapshot. When writes are needed, replan under the graph writer's lock. */
export async function importBeads(owner: DatabaseOwner, manifest: KindsManifest, author: () => Promise<ProducerBinding>,
  file: string, lines: readonly BeadsLine[]) {
  const declaration = manifest.mapping?.get('beads');
  if (declaration === undefined) throw new AuthoredRefusal(400, `${manifest.file}:1: no beads import mapping is published`);
  const mapping = declaration;
  const reference = mapping.externalReference;
  const closeReason = mapping.fields['close_reason'];
  const contract = graphContractOf(manifest);
  const comment = workComment(manifest, contract, mapping.kind);
  for (const slot of beadsMappedFields) {
    if (!mapping.values.has(mapping.fields[slot]!)) {
      throw new AuthoredRefusal(400, `${manifest.file}:${mapping.line}: beads ${slot} needs a declared value mapping`);
    }
  }

  async function load(tx: OuterTransaction) {
    const taskFields = Object.values(mapping.fields);
    const fields = new Map<string, string[]>([[reference.kind, []], [mapping.kind, taskFields]]);
    const edgeKinds = new Set([reference.edge, ...Object.values(mapping.edges)]);
    if (comment !== undefined) {
      const commentFields = [...fields.get(comment.kind) ?? [], comment.text, comment.time];
      if (comment.externalAuthor !== undefined) commentFields.push(comment.externalAuthor);
      fields.set(comment.kind, commentFields);
      edgeKinds.add(comment.attachment);
    }
    const requests: AssertionRecordRequest[] = [
      ...[...fields].map(([kind, fields]) => ({ sort: 'vertex' as const, kind, fields })),
      ...[...edgeKinds].map(kind => ({ sort: 'edge' as const, kind, fields: [] })),
    ];
    const groups = await readKindsAssertions(tx, requests, {
      contract, currentStatement: true, currentValues: true, includeEvidence: false, selectedOnly: true,
    }, 'values');
    const byUid = new Map<string, AssertionRecord>();
    const byKind = new Map<string, Map<number, AssertionRecord>>();
    const byKey = new Map<string, AssertionRecord>();
    const incoming = new Map<number, number[]>();
    const edges = new Set<string>();
    for (const [index, request] of requests.entries()) {
      if (request.sort === 'vertex') {
        const rows = groups[index]!;
        byKind.set(request.kind, new Map(rows.map(row => [row.id, row])));
        for (const row of rows) {
          byUid.set(row.uid, row);
          if (Object.keys(row.key).length > 0) byKey.set(canonicalJson([request.kind, row.key]), row);
        }
      } else for (const row of groups[index]!) {
        edges.add(edgeKey(request.kind, row.from!, row.to!));
        if (request.kind === reference.edge) {
          const sources = incoming.get(row.to!) ?? [];
          sources.push(row.from!);
          incoming.set(row.to!, sources);
        }
      }
    }
    const find = (ref: EntityRefDraft) => ref.uid === undefined ? byKey.get(canonicalJson([ref.kind, ref.key])) : byUid.get(ref.uid);
    const hasEdge = ({ kind, from, to }: Link) => {
      const left = find(from)?.id;
      const right = find(to)?.id;
      return left !== undefined && right !== undefined && edges.has(edgeKey(kind, left, right));
    };
    return { find, hasEdge, byKind, incoming };
  }

  const fieldTypes = new Map(contract.vertex.map(kind => [kind.name, new Map(kind.fields.map(field => [field.name, field.type]))]));
  function matches(row: AssertionRecord, kind: string, name: string, value: unknown): boolean {
    const held = row.values[name] ?? row.key[name] ?? null;
    if (fieldTypes.get(kind)?.get(name) === 'timestamp' && typeof held === 'string' && typeof value === 'string') {
      return Date.parse(held) === Date.parse(value);
    }
    return canonicalJson(held) === canonicalJson(value);
  }

  async function plan(tx: OuterTransaction, actor?: ProducerBinding) {
    const held = await load(tx);
    const taskCounts = count();
    const commentCounts = count();
    const unknownLinks = count();
    const relations = new Map(Object.keys(mapping.edges).map(type => [type, count()]));
    const diagnostics: string[] = [];
    const accepted: RecordDraft[] = [];
    const importedTasks = new Map<string, { line: number; ref: EntityRefDraft }>();
    const seenTasks = new Set<string>();
    const seenComments = new Set<string>();
    const seenLinks = new Set<string>();
    const reservedKeys = new Set<string>();
    const prerequisite = manifest.semanticBindings?.get('work-queue')?.edges?.['prerequisite'];
    const refused = (line: number, label: string, error: unknown) => diagnostics.push(`${file}:${line}: ${label}: ${detail(error)}`);
    const producer = actor === undefined ? undefined : producerIdentityOf(actor);

    function process(line: number, label: string, counts: Count, work: () => Omit<RecordDraft, 'line' | 'label' | 'counts'>) {
      counts.inFile++;
      try { return { line, label, counts, ...work() }; }
      catch (error) {
        if (error instanceof Unmapped) counts.unmapped++;
        else counts.skipped++;
        refused(line, label, error);
      }
    }

    function upsert(kind: string, system: string, id: string, values: Record<string, unknown>, words?: string,
      attachments: (ref: EntityRefDraft) => Link[] = () => []): Omit<RecordDraft, 'line' | 'label' | 'counts'> {
      const declaration = manifest.kinds.get(kind);
      if (!isPersonAuthored(declaration)) throw new Error(`kind "${kind}" does not allow person-authored entities`);
      const source = { kind: reference.kind, key: { [reference.fields['system']!]: system, [reference.fields['externalId']!]: id } };
      const existing = held.find(source);
      if (existing !== undefined) {
        const incoming = held.incoming.get(existing.id) ?? [];
        if (incoming.length !== 1) throw new Error('external reference must identify exactly one entity');
        const target = held.byKind.get(kind)?.get(incoming[0]!);
        if (target === undefined) throw new Error(`external reference does not identify an active ${kind}`);
        const ref = { kind, uid: target.uid, key: target.key } as EntityRefDraft;
        const attached = attachments(ref);
        if (!attached.every(held.hasEdge)) throw new Error('external reference belongs to an entity attached elsewhere');
        const keyFields = declaration.key ?? [];
        const delta = Object.fromEntries(Object.entries(values).filter(([field, value]) => !matches(target, kind, field, value)));
        for (const field of keyFields) if (Object.hasOwn(delta, field)) throw new Error(`field "${field}": an identity key cannot be edited`);
        const expectedEdges = [{ kind: reference.edge, from: ref, to: source }, ...attached];
        return Object.keys(delta).length === 0
          ? { entity: { ref, values }, vertices: [], edges: [], expectedEdges }
          : { entity: { ref, values }, vertices: [{ ...ref, values: delta }], edges: [], expectedEdges, change: 'updated' };
      }
      if (!isPersonAuthored(manifest.kinds.get(reference.kind))) throw new Error(`kind "${reference.kind}" does not allow person-authored entities`);
      for (const field of declaration.fields ?? []) {
        if (values[field.name] == null && field.nullable !== true) throw new Error(`field "${field.name}": a value is required`);
      }
      const key = Object.fromEntries((declaration.key ?? []).map(name => [name, values[name]])) as Record<string, KeyValueDraft>;
      const keyless = Object.keys(key).length === 0 && (declaration.keyEdges?.length ?? 0) === 0;
      const ref: EntityRefDraft = { kind, key, ...(keyless ? { uid: declaration.uidBirth === 'random' ? randomBirthUid() : newUid() } : {}) };
      if (ref.uid === undefined) {
        const identity = canonicalJson([kind, key]);
        if (held.find(ref) !== undefined || reservedKeys.has(identity)) throw new Error('key: an entity with these key values already exists');
        reservedKeys.add(identity);
      }
      const opinions = Object.fromEntries(Object.entries(values).filter(([name]) => !Object.hasOwn(key, name)));
      const edges = [{ kind: reference.edge, from: ref, to: source }, ...attachments(ref)];
      return { entity: { ref, values }, vertices: [
        { ...source, values: reference.fields['link'] === undefined ? {} : { [reference.fields['link']]: null } },
        { ...ref, values: opinions },
      ], edges, expectedEdges: edges, change: 'created', ...(words === undefined ? {} : { words }) };
    }

    async function publish(batch: readonly RecordDraft[]): Promise<void> {
      if (batch.length === 0) return;
      if (actor !== undefined && producer !== undefined) {
        const outcome = await withSavepoint(tx, attempt => withSpan('graph.beads.import-batch', { 'beads.records': batch.length }, async () => {
          // Each distinct original request belongs on its own operation. Comment and edge records have no request words.
          const groups = new Map<string | undefined, RecordDraft[]>();
          for (const record of batch) {
            const group = groups.get(record.words) ?? [];
            group.push(record);
            groups.set(record.words, group);
          }
          const lineage = { producer: producer.producer, producerVersion: producer.version };
          for (const [words, group] of groups) {
            if (words !== undefined) requestBytes(words);
            const capability = await activateGraphProducer(attempt, contract, actor);
            if (words !== undefined) {
              bindWriteCapability(attempt, { ...capability, permissions: [...capability.permissions,
                { kind: 'system.operation', properties: ['words'], assert: true, retractOwn: false }] });
              const operation = await attempt.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid=$1::uuid', [capability.operationUid]);
              await writeAssertion(attempt, contract, { sort: 'vertex', kind: 'system.operation',
                subjectId: operation.rows[0]!.id, property: 'words', operation: 'assert', value: words });
            }
            const drafts = {
              vertices: group.flatMap(record => record.vertices.map(vertex => ({ ...vertex, ...lineage }))),
              edges: group.flatMap(record => record.edges.map(edge => ({ ...edge, ...lineage }))),
              removals: [],
            };
            // A closure note is a quotation from the external tracker. Its
            // mention syntax has no meaning in this graph.
            await publishGraphDrafts(attempt, contract, drafts, 1, {
              literalVertexField: closeReason === undefined ? undefined : { kind: mapping.kind, name: closeReason },
            });
          }
          // The writer checks work rules. Run deferred graph constraints while the savepoint can still roll them back.
          await attempt.query('SET CONSTRAINTS ALL IMMEDIATE');
          await attempt.query('SET CONSTRAINTS ALL DEFERRED');
        }));
        if (!outcome.ok) {
          if (batch.length === 1) {
            const record = batch[0]!;
            record.counts.skipped++;
            refused(record.line, record.label, outcome.error);
          } else {
            const middle = Math.floor(batch.length / 2);
            await publish(batch.slice(0, middle));
            await publish(batch.slice(middle));
          }
          return;
        }
      }
      accepted.push(...batch);
    }

    async function apply(records: readonly RecordDraft[]) {
      const changed = records.filter(record => record.change !== undefined);
      accepted.push(...records.filter(record => record.change === undefined));
      for (let offset = 0; offset < changed.length; offset += BATCH_SIZE) await publish(changed.slice(offset, offset + BATCH_SIZE));
    }

    const tasks = new Map<RecordDraft, string>();
    for (const row of lines) {
      const task = row.task.value;
      const label = task === undefined ? 'task' : `task ${JSON.stringify(task.id)}`;
      const record = process(row.line, label, taskCounts, () => {
        if (task === undefined) throw new Error(row.task.error);
        if (seenTasks.has(task.id)) throw new Error('duplicate source identifier');
        seenTasks.add(task.id);
        return upsert(mapping.kind, reference.system, task.id, taskValues(mapping, task), task.description ?? undefined);
      });
      if (record !== undefined) tasks.set(record, task!.id);
    }
    await apply([...tasks.keys()]);
    for (const record of accepted) importedTasks.set(tasks.get(record)!, { line: record.line, ref: record.entity!.ref });

    const comments: RecordDraft[] = [];
    const dependencies: RecordDraft[] = [];
    for (const row of lines) {
      const source = row.task.value?.id;
      const item = source === undefined ? undefined : importedTasks.get(source);
      for (const entry of row.comments) {
        const value = entry.value;
        const label = value === undefined ? 'beads comment' : `comment ${JSON.stringify(value.id)}`;
        const record = process(row.line, label, commentCounts, () => {
          if (value === undefined) throw new Error(entry.error);
          if (item?.line !== row.line || (value.issue_id !== undefined && value.issue_id !== source)) {
            throw new Error('comment has no matching imported task');
          }
          if (comment?.externalAuthor === undefined) throw new Unmapped('the catalogue has no imported comment author field');
          const id = String(value.id);
          if (seenComments.has(id)) throw new Error('duplicate source identifier');
          seenComments.add(id);
          return upsert(comment.kind, `${reference.system}:comment`, id, {
            [comment.text]: value.text, [comment.time]: value.created_at, [comment.externalAuthor]: value.author,
          }, undefined, from => [{ kind: comment.attachment, from, to: item.ref }]);
        });
        if (record !== undefined) comments.push(record);
      }
      for (const entry of row.dependencies) {
        const value = entry.value;
        const label = value === undefined ? 'link' : `link ${JSON.stringify(value.type)} to ${JSON.stringify(value.depends_on_id)}`;
        const counts = value === undefined ? unknownLinks : (relations.get(value.type) ?? count());
        if (value !== undefined) relations.set(value.type, counts);
        const record = process(row.line, label, counts, () => {
          if (value === undefined) throw new Error(entry.error);
          if (!Object.hasOwn(mapping.edges, value.type)) throw new Unmapped('link type has no declared mapping');
          const kind = mapping.edges[value.type]!;
          const target = importedTasks.get(value.depends_on_id);
          if (item?.line !== row.line || target === undefined || (value.issue_id !== undefined && value.issue_id !== source)) {
            throw new Error('both endpoints must match imported tasks');
          }
          const reverse = prerequisite?.kind === kind && prerequisite.direction === 'to';
          const from = reverse ? target.ref : item.ref;
          const to = reverse ? item.ref : target.ref;
          const key = canonicalJson([kind, from.uid ?? from.key, to.uid ?? to.key]);
          if (seenLinks.has(key)) throw new Error('duplicate source link');
          seenLinks.add(key);
          const link = { kind, from, to };
          return held.hasEdge(link)
            ? { vertices: [], edges: [], expectedEdges: [link] }
            : { vertices: [], edges: [link], expectedEdges: [link], change: 'created' };
        });
        if (record !== undefined) dependencies.push(record);
      }
    }
    await apply(comments);
    await apply(dependencies);
    return { accepted, diagnostics, taskCounts, commentCounts, unknownLinks, relations, held, refused };
  }

  let result = await owner.transaction('snapshot', tx => plan(tx));
  let committed = result.held;
  if (result.accepted.some(record => record.change !== undefined)) {
    const actor = await author();
    result = await owner.transaction('write', async tx => {
      await acquireGraphWriteLock(tx);
      return plan(tx, actor);
    });
    committed = await owner.transaction('snapshot', load);
  }
  const { accepted, diagnostics, taskCounts, commentCounts, unknownLinks, relations, refused } = result;
  for (const record of accepted) {
    if (record.change !== undefined) record.counts[record.change]++;
    const entity = record.entity;
    const row = entity === undefined ? undefined : committed.find(entity.ref);
    const valuesMatch = entity === undefined || (row !== undefined && Object.entries(entity.values)
      .every(([name, value]) => matches(row, entity.ref.kind, name, value)));
    if (valuesMatch && record.expectedEdges.every(committed.hasEdge)) record.counts.inStore++;
    else {
      record.counts.skipped++;
      refused(record.line, record.label, 'record is missing or differs in the committed graph');
    }
  }
  const links = count();
  for (const group of [unknownLinks, ...relations.values()]) for (const key of Object.keys(links) as (keyof Count)[]) links[key] += group[key];
  const ok = diagnostics.length === 0 && [taskCounts, commentCounts, links].every(group => group.inFile === group.inStore);
  return { ok, file, tasks: taskCounts, comments: commentCounts, links,
    relations: Object.fromEntries([...relations].sort(([left], [right]) => byCodePoint(left, right))), diagnostics };
}
