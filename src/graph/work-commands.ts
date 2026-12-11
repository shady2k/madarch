import type { DatabaseOwner } from '../adapters/database-owner.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { byCodePoint } from '../model/order.js';
import { authoredEntity, AuthoredRefusal } from './authored.js';
import { entityId, resolveEntityId } from './entity-id.js';
import { producerIdentityOf, type ProducerBinding } from './producer-binding.js';
import { claimWork, releaseWork, resolveWorkRef, workComment, workIdentities } from './work-queue.js';
import { acquireGraphWriteLock } from './write.js';

export type WorkCommand =
  | { action: 'create'; kind?: string; title: string; words: string; priority?: string; parent?: string; blockers?: readonly string[]; fields?: Record<string, unknown> }
  | { action: 'claim'; id: string; override?: string; allowBlockers?: readonly string[] }
  | { action: 'release-hold'; id: string }
  | { action: 'status'; id: string; status: string }
  | { action: 'close'; id: string }
  | { action: 'label'; id: string; add?: readonly string[]; remove?: readonly string[] }
  | { action: 'add-comment'; id: string; text: string };

export async function changeWork(owner: DatabaseOwner, manifest: KindsManifest, prefix: string, actor: ProducerBinding, command: WorkCommand) {
  if (command.action === 'claim') {
    const { uid } = await owner.transaction('snapshot', tx => resolveWorkRef(tx, manifest, prefix, command.id));
    return claimWork(owner, manifest, actor, uid, { overrideReason: command.override, allowedBlockers: command.allowBlockers, prefix });
  }
  if (command.action === 'release-hold') {
    const id = await owner.transaction('snapshot', async tx => resolveEntityId(prefix, command.id, await workIdentities(tx)));
    return { released: await releaseWork(owner, manifest, actor, id) };
  }

  const contract = graphContractOf(manifest);
  const queue = manifest.semanticBindings?.get('work-queue');
  const hierarchy = queue?.edges?.['hierarchy'];
  const dependency = queue?.edges?.['prerequisite'];
  return owner.transaction('write', async tx => {
    await acquireGraphWriteLock(tx);
    if (command.action === 'create') {
      const nativeKinds = [...manifest.kinds.values()].filter(kind => kind.uidBirth === 'random' && kind.statusWorkflow?.queue !== undefined);
      const name = command.kind ?? manifest.semanticBindings?.get('work-create')?.kind
        ?? (nativeKinds.length === 1 ? nativeKinds[0]?.name : undefined);
      if (name === undefined) throw new AuthoredRefusal(400, 'the catalogue does not declare a default work kind; use --kind');
      const kind = manifest.kinds.get(name);
      const workflow = contract.vertex.find(vertex => vertex.name === name)?.statusWorkflow;
      if (kind === undefined || workflow === undefined) throw new AuthoredRefusal(400, `kind ${JSON.stringify(name)}: no work status workflow`);
      if (command.title.trim() === '') throw new AuthoredRefusal(400, 'field "title": a title is required');
      const parent = command.parent === undefined ? undefined : await resolveWorkRef(tx, manifest, prefix, command.parent);
      const blockers = await Promise.all((command.blockers ?? []).map(ref => resolveWorkRef(tx, manifest, prefix, ref)));
      if (parent !== undefined && hierarchy?.direction !== 'from') throw new AuthoredRefusal(400, 'parent: the catalogue does not declare a work hierarchy');
      if (blockers.length > 0 && dependency === undefined) throw new AuthoredRefusal(400, 'blocked-by: the catalogue does not declare work dependencies');
      const values: Record<string, unknown> = { ...command.fields, [kind.title]: command.title,
        ...(workflow.queue === undefined ? {} : { [workflow.field]: workflow.queue.ready }),
        ...(command.priority === undefined ? {} : { [queue?.fields['urgency'] ?? 'priority']: command.priority }) };
      // A recorded item needs the labels its gates read (its milestone and its area): a parent
      // lends its own, and an item that would stand without any is refused where it is declared.
      const labelsField = (kind.fields ?? []).find(field => field.name === 'labels');
      if (labelsField !== undefined && !(Array.isArray(values[labelsField.name]) && (values[labelsField.name] as unknown[]).length > 0)) {
        const inherited = parent === undefined ? undefined
          : (await authoredEntity(tx, manifest, prefix, undefined, 'read', parent.kind, { uid: parent.uid })).entity!.values[labelsField.name];
        if (!Array.isArray(inherited) || inherited.length === 0) {
          throw new AuthoredRefusal(400, `${workflow.file}:${workflow.line}: a new work item needs a label for its milestone and its area; pass --field 'labels=[…]', or --parent <id> so it inherits the parent's`);
        }
        values[labelsField.name] = inherited;
      }
      const result = await authoredEntity(tx, manifest, prefix, actor, 'create', kind.name, { values, words: command.words }, entity => [
        ...(parent === undefined ? [] : [{ kind: hierarchy!.kind, from: entity, to: parent }]),
        ...[...new Map(blockers.map(blocker => [blocker.uid, blocker])).values()].map(blocker => ({ kind: dependency!.kind,
          from: dependency!.direction === 'to' ? blocker : entity, to: dependency!.direction === 'to' ? entity : blocker })),
      ]);
      const ids = await workIdentities(tx);
      return { ...result.entity!, id: entityId(prefix, result.entity!.uid, ids), kind: kind.name };
    }
    const target = await resolveWorkRef(tx, manifest, prefix, command.id);
    if (command.action === 'add-comment') {
      if (command.text.trim() === '') throw new AuthoredRefusal(400, 'field "body": a comment is required');
      const comment = workComment(manifest, contract, target.kind);
      if (comment === undefined) {
        throw new AuthoredRefusal(400, `kind "${target.kind}": the catalogue does not allow attached comments`);
      }
      const values = { [comment.text]: command.text, [comment.time]: new Date().toISOString() };
      const entity = (await authoredEntity(tx, manifest, prefix, actor, 'create', comment.kind, { values, words: command.text },
        entity => [
          { kind: comment.attachment, from: entity, to: target },
          { kind: comment.author, from: entity, to: { kind: 'person', uid: producerIdentityOf(actor).principalUid, key: {} } },
        ])).entity!;
      return { ...entity, id: entityId(prefix, entity.uid, await workIdentities(tx)) };
    }
    if (command.action === 'label') {
      const kind = manifest.kinds.get(target.kind);
      const labelsField = (kind?.fields ?? []).find(field => field.name === 'labels');
      if (labelsField === undefined) throw new AuthoredRefusal(400, `${kind?.statusWorkflow?.file ?? manifest.file}:${kind?.statusWorkflow?.line ?? 1}: kind "${target.kind}" declares no labels field`);
      const current = (await authoredEntity(tx, manifest, prefix, undefined, 'read', target.kind, { uid: target.uid })).entity!.values[labelsField.name];
      const held = Array.isArray(current) ? current.map(String) : [];
      const remove = new Set((command.remove ?? []).map(String));
      const added = [...new Set((command.add ?? []).map(String))].filter(label => !held.includes(label));
      if (added.length === 0 && !held.some(label => remove.has(label))) return { uid: target.uid, labels: held, added: [], removed: [] };
      const labels = [...held.filter(label => !remove.has(label)), ...added].sort(byCodePoint);
      const entity = (await authoredEntity(tx, manifest, prefix, actor, 'edit', target.kind, { uid: target.uid, values: { [labelsField.name]: labels } })).entity!;
      return { ...entity, id: entityId(prefix, entity.uid, await workIdentities(tx)), labels, added,
        removed: held.filter(label => remove.has(label)) };
    }
    const workflow = contract.vertex.find(vertex => vertex.name === target.kind)?.statusWorkflow;
    if (workflow === undefined) throw new AuthoredRefusal(400, `kind "${target.kind}": no work status workflow`);
    let status: string;
    if (command.action === 'status') status = command.status;
    else {
      const current = (await authoredEntity(tx, manifest, prefix, undefined, 'read', target.kind, { uid: target.uid })).entity!.values[workflow.field];
      const closed = workflow.satisfies ?? [];
      const available = closed.filter(to => current == null || workflow.transitions.some(rule => rule.from === current && rule.to === to));
      const wanted = typeof current === 'string' && closed.includes(current) ? current : available[0];
      if (wanted === undefined) throw new AuthoredRefusal(400, `${workflow.file}:${workflow.line}: kind "${target.kind}", no closing transition from ${JSON.stringify(current)}`);
      status = wanted;
    }
    const entity = (await authoredEntity(tx, manifest, prefix, actor, 'edit', target.kind, { uid: target.uid, values: { [workflow.field]: status } })).entity!;
    return { ...entity, id: entityId(prefix, entity.uid, await workIdentities(tx)) };
  });
}
