import type { DatabaseOwner, OuterTransaction } from '../adapters/database-owner.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { beadsMappedFields, type BeadsLine, type BeadsTask } from '../product/beads-export.js';
import type { KindsManifest, SourceMapping } from '../product/manifest/kinds.js';
import { authoredEntity, AuthoredRefusal } from './authored.js';
import type { EdgeDraft, EntityRefDraft } from './contract.js';
import { activateGraphProducer, producerIdentityOf, type ProducerBinding } from './producer-binding.js';
import { readKindsAssertions, type AssertionRecord, type AssertionRecordRequest } from './records.js';
import { workComment } from './work-queue.js';
import { acquireGraphWriteLock, canonicalJson, publishGraphDrafts } from './write.js';

function count() {
  return { inFile: 0, inStore: 0, skipped: 0, unmapped: 0, created: 0, updated: 0 };
}
type Count = ReturnType<typeof count>;
type Link = Omit<EdgeDraft, 'producer' | 'producerVersion'>;
type Ref = EntityRefDraft & { uid: string };
type Entity = { ref: Ref; source: Ref; values: Record<string, unknown>; change: 'created' | 'updated' | 'unchanged' };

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

/** Each source record commits independently. Every identity check and write shares the graph's writer lock. */
export async function importBeads(owner: DatabaseOwner, manifest: KindsManifest, prefix: string, actor: ProducerBinding,
  file: string, lines: readonly BeadsLine[]) {
  const mapping = manifest.mapping?.get('beads');
  if (mapping === undefined) throw new AuthoredRefusal(400, `${manifest.file}:1: no beads import mapping is published`);
  const reference = mapping.externalReference;
  const contract = graphContractOf(manifest);
  const comment = workComment(manifest, contract, mapping.kind);
  for (const slot of beadsMappedFields) {
    if (!mapping.values.has(mapping.fields[slot]!)) {
      throw new AuthoredRefusal(400, `${manifest.file}:${mapping.line}: beads ${slot} needs a declared value mapping`);
    }
  }
  const read = async (tx: OuterTransaction, requests: readonly AssertionRecordRequest[]) =>
    readKindsAssertions(tx, requests, { contract, currentStatement: true, currentValues: true, includeEvidence: false, selectedOnly: true }, 'values');
  const vertex = (kind: string, options: Partial<AssertionRecordRequest> = {}): AssertionRecordRequest =>
    ({ sort: 'vertex', kind, fields: [], ...options });
  const edge = (kind: string, direction: 'from' | 'to', ids: number[]): AssertionRecordRequest =>
    ({ sort: 'edge', kind, fields: [], edgeEndpoints: { direction, ids } });
  const taskCounts = count();
  const commentCounts = count();
  const unknownLinks = count();
  const relations = new Map(Object.keys(mapping.edges).map(type => [type, count()]));
  const diagnostics: string[] = [];
  const refused = (line: number, label: string, error: unknown) => diagnostics.push(`${file}:${line}: ${label}: ${detail(error)}`);
  const importedTasks = new Map<string, Entity>();
  const importedRows = new Set<number>();
  const seenTasks = new Set<string>();
  const seenComments = new Set<string>();
  const seenLinks = new Set<string>();
  const pending: { line: number; label: string; counts: Count; vertices: Ref[]; edges: Link[]; entity?: Entity }[] = [];

  async function process<T>(line: number, label: string, counts: Count, work: () => Promise<T>): Promise<T | undefined> {
    counts.inFile++;
    try { return await work(); }
    catch (error) {
      if (error instanceof Unmapped) counts.unmapped++;
      else counts.skipped++;
      refused(line, label, error);
    }
  }

  const write = <T>(work: (tx: OuterTransaction) => Promise<T>) => owner.transaction('write', async tx => {
    await acquireGraphWriteLock(tx);
    return work(tx);
  });
  const refOf = (kind: string, row: AssertionRecord): Ref => ({ kind, uid: row.uid, key: {} });
  function matches(row: AssertionRecord, kind: string, name: string, value: unknown): boolean {
    const held = row.values[name] ?? null;
    const type = contract.vertex.find(item => item.name === kind)?.fields.find(field => field.name === name)?.type;
    if (type === 'timestamp' && typeof held === 'string' && typeof value === 'string') {
      return new Date(held).toISOString() === new Date(value).toISOString();
    }
    return canonicalJson(held) === canonicalJson(value);
  }

  async function upsert(kind: string, system: string, id: string, values: Record<string, unknown>, words?: string,
    attachments: (entity: EntityRefDraft) => Link[] = () => []): Promise<Entity> {
    return write(async tx => {
      const key = { [reference.fields['system']!]: system, [reference.fields['externalId']!]: id };
      const [existing] = (await read(tx, [vertex(reference.kind, { subjectKeys: [key] })]))[0]!;
      let held: AssertionRecord | undefined;
      if (existing !== undefined) {
        const [links] = await read(tx, [edge(reference.edge, 'to', [existing.id])]);
        if (links!.length !== 1) throw new Error('external reference must identify exactly one entity');
        const [target] = (await read(tx, [vertex(kind, { subjectIds: [links![0]!.from!], fields: Object.keys(values) })]))[0]!;
        if (target === undefined) throw new Error(`external reference does not identify an active ${kind}`);
        held = target;
      }
      const source = existing === undefined
        ? { kind: reference.kind, key, uid: (await authoredEntity(tx, manifest, prefix, actor, 'create', reference.kind, {
          values: { ...key, ...(reference.fields['link'] === undefined ? {} : { [reference.fields['link']]: null }) },
        })).entity!.uid }
        : refOf(reference.kind, existing);
      if (held === undefined) {
        const { entity } = await authoredEntity(tx, manifest, prefix, actor, 'create', kind, { values, ...(words === undefined ? {} : { words }) },
          from => [{ kind: reference.edge, from, to: source }, ...attachments(from)]);
        return { ref: { kind, uid: entity!.uid, key: {} }, source, values, change: 'created' };
      }
      const ref = refOf(kind, held);
      for (const link of attachments(ref)) {
        const [targets, links] = await read(tx, [
          vertex(link.to.kind, { subjectUids: [link.to.uid!] }), edge(link.kind, 'from', [held.id]),
        ]);
        if (!targets?.[0] || !links!.some(row => row.to === targets[0]!.id)) {
          throw new Error('external reference belongs to an entity attached elsewhere');
        }
      }
      const delta = Object.fromEntries(Object.entries(values).filter(([field, value]) => !matches(held, kind, field, value)));
      if (Object.keys(delta).length > 0) {
        await authoredEntity(tx, manifest, prefix, actor, 'edit', kind, { uid: held.uid, values: delta });
      }
      return { ref, source, values, change: Object.keys(delta).length === 0 ? 'unchanged' : 'updated' };
    });
  }

  const recordEntity = (value: Entity, line: number, label: string, counts: Count, edges: Link[] = []) => {
    if (value.change !== 'unchanged') counts[value.change]++;
    pending.push({ line, label, counts, vertices: [value.ref, value.source], entity: value,
      edges: [{ kind: reference.edge, from: value.ref, to: value.source }, ...edges] });
  };
  for (const row of lines) {
    const task = row.task.value;
    const label = task === undefined ? 'task' : `task ${JSON.stringify(task.id)}`;
    const saved = await process(row.line, label, taskCounts, async () => {
      if (task === undefined) throw new Error(row.task.error);
      if (seenTasks.has(task.id)) throw new Error('duplicate source identifier');
      seenTasks.add(task.id);
      return upsert(mapping.kind, reference.system, task.id, taskValues(mapping, task), task.description ?? undefined);
    });
    if (saved !== undefined) {
      importedTasks.set(task!.id, saved);
      importedRows.add(row.line);
      recordEntity(saved, row.line, label, taskCounts);
    }
    for (const entry of row.comments) {
      const value = entry.value;
      const label = value === undefined ? 'beads comment' : `comment ${JSON.stringify(value.id)}`;
      const savedComment = await process(row.line, label, commentCounts, async () => {
        if (value === undefined) throw new Error(entry.error);
        if (saved === undefined || (value.issue_id !== undefined && value.issue_id !== task!.id)) {
          throw new Error('comment has no matching imported task');
        }
        if (comment?.externalAuthor === undefined) throw new Unmapped('the catalogue has no imported comment author field');
        const id = String(value.id);
        if (seenComments.has(id)) throw new Error('duplicate source identifier');
        seenComments.add(id);
        return upsert(comment.kind, `${reference.system}:comment`, id, {
          [comment.text]: value.text, [comment.time]: value.created_at, [comment.externalAuthor]: value.author,
        }, undefined, from => [{ kind: comment.attachment, from, to: saved.ref }]);
      });
      if (savedComment !== undefined) recordEntity(savedComment, row.line, label, commentCounts,
        [{ kind: comment!.attachment, from: savedComment.ref, to: saved!.ref }]);
    }
  }

  // All candidate tasks are now present, including targets named later in the export.
  const prerequisite = manifest.semanticBindings?.get('work-queue')?.edges?.['prerequisite'];
  const producer = producerIdentityOf(actor);
  for (const row of lines) {
    const source = row.task.value?.id;
    for (const entry of row.dependencies) {
      const value = entry.value;
      const label = value === undefined ? 'link' : `link ${JSON.stringify(value.type)} to ${JSON.stringify(value.depends_on_id)}`;
      const counts = value === undefined ? unknownLinks : (relations.get(value.type) ?? count());
      if (value !== undefined) relations.set(value.type, counts);
      const result = await process(row.line, label, counts, async () => {
        if (value === undefined) throw new Error(entry.error);
        if (!Object.hasOwn(mapping.edges, value.type)) throw new Unmapped('link type has no declared mapping');
        const kind = mapping.edges[value.type]!;
        const item = source === undefined ? undefined : importedTasks.get(source);
        const target = importedTasks.get(value.depends_on_id);
        if (!importedRows.has(row.line) || item === undefined || target === undefined || (value.issue_id !== undefined && value.issue_id !== source)) {
          throw new Error('both endpoints must match imported tasks');
        }
        const reverse = prerequisite?.kind === kind && prerequisite.direction === 'to';
        const from = reverse ? target.ref : item.ref;
        const to = reverse ? item.ref : target.ref;
        const key = canonicalJson([kind, from.uid, to.uid]);
        if (seenLinks.has(key)) throw new Error('duplicate source link');
        seenLinks.add(key);
        const link = { kind, from, to };
        const created = await write(async tx => {
          const [fromRows, toRows] = await read(tx, [
            vertex(from.kind, { subjectUids: [from.uid] }), vertex(to.kind, { subjectUids: [to.uid] }),
          ]);
          if (!fromRows?.[0] || !toRows?.[0]) throw new Error('an imported endpoint is no longer active');
          const [links] = await read(tx, [edge(kind, 'from', [fromRows[0].id])]);
          if (links!.some(held => held.to === toRows[0]!.id)) return false;
          await activateGraphProducer(tx, contract, actor);
          await publishGraphDrafts(tx, contract, { vertices: [], removals: [],
            edges: [{ ...link, producer: producer.producer, producerVersion: producer.version }] });
          return true;
        });
        return { link, created };
      });
      if (result !== undefined) {
        if (result.created) counts.created++;
        pending.push({ line: row.line, label, counts, vertices: [result.link.from, result.link.to], edges: [result.link] });
      }
    }
  }

  // Reconcile the file's identities and endpoints in one committed snapshot.
  await owner.transaction('snapshot', async tx => {
    const uids = new Map<string, Set<string>>();
    for (const item of pending) for (const ref of item.vertices) {
      const group = uids.get(ref.kind) ?? new Set<string>();
      group.add(ref.uid);
      uids.set(ref.kind, group);
    }
    const fieldNames = new Map<string, Set<string>>();
    for (const { entity } of pending) {
      if (entity === undefined) continue;
      const fields = fieldNames.get(entity.ref.kind) ?? new Set<string>();
      for (const name of Object.keys(entity.values)) fields.add(name);
      fieldNames.set(entity.ref.kind, fields);
    }
    const rows = await read(tx, [...uids].map(([kind, ids]) =>
      vertex(kind, { subjectUids: [...ids], fields: [...fieldNames.get(kind) ?? []] })));
    const vertices = new Map(rows.flat().map(row => [row.uid, row]));
    const endpoints = new Map<string, Set<number>>();
    for (const item of pending) for (const link of item.edges) {
      const from = vertices.get(link.from.uid!)?.id;
      if (from === undefined) continue;
      const group = endpoints.get(link.kind) ?? new Set<number>();
      group.add(from);
      endpoints.set(link.kind, group);
    }
    const groups = [...endpoints];
    const edges = new Set((await read(tx, groups.map(([kind, ids]) => edge(kind, 'from', [...ids]))))
      .flatMap((rows, index) => rows.map(row => canonicalJson([groups[index]![0], row.from, row.to]))));
    for (const item of pending) {
      const entity = item.entity;
      const row = entity === undefined ? undefined : vertices.get(entity.ref.uid);
      const valuesMatch = entity === undefined || (row !== undefined && Object.entries(entity.values)
        .every(([name, value]) => matches(row, entity.ref.kind, name, value)));
      if (valuesMatch && item.vertices.every(ref => vertices.has(ref.uid)) && item.edges.every(link =>
        edges.has(canonicalJson([link.kind, vertices.get(link.from.uid!)?.id, vertices.get(link.to.uid!)?.id])))) {
        item.counts.inStore++;
      } else {
        item.counts.skipped++;
        refused(item.line, item.label, 'record is missing or differs in the committed graph');
      }
    }
  });
  const links = count();
  for (const group of [unknownLinks, ...relations.values()]) for (const key of Object.keys(links) as (keyof Count)[]) links[key] += group[key];
  const ok = diagnostics.length === 0 && [taskCounts, commentCounts, links].every(group => group.inFile === group.inStore);
  return { ok, file, tasks: taskCounts, comments: commentCounts, links, relations: Object.fromEntries(relations), diagnostics };
}
