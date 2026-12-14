import { retainedSourceAddress, sourceAddress } from '../address.js';
import { entityHref } from './connection.js';
import { shortHash } from './format.js';
import { follow } from './relations.js';
import type { SectionContext } from './types.js';
import { ProvenanceChip, type ProvenancePart } from './ui/provenance-chip.js';

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/**
 * The parts of one value's provenance, in the reader's order: who stated it, the places it was read at, and the
 * revision it was read at. A template hands one provenance object (a details row) or the list of a field's assertions,
 * where the selected assertion is the value the reader sees — an entity's name, a foreign key's constraint
 * (madarch-47vw.40).
 */
export function provenanceParts(value: unknown, base: string, translate: (key: string, options: Record<string, unknown>) => string, repositoryFromTrail?: string): ProvenancePart[] {
  if (typeof value === 'string') {
    return value.split(' · ').flatMap(part => {
      const label = part.trim();
      const digest = label.split(':', 1)[0] ?? '';
      if (label === '' || (digest.length === 64 && shortHash(digest) !== undefined)) return [];
      return [{ label: label.length === 40 ? shortHash(label) ?? label : label }];
    });
  }
  const provenance = record(Array.isArray(value) ? value.find(item => record(item)['selected'] === true) : value);
  const evidence = Array.isArray(provenance['evidence']) ? provenance['evidence'].map(record) : [];
  const parts: ProvenancePart[] = [];
  for (const entry of evidence) {
    const target = record(entry['target']);
    const locator = record(entry['locator']);
    const path = text(locator['path']) ?? text(target['label']);
    if (path === undefined || (path.length >= 40 && shortHash(path) !== undefined)) continue;
    const line = typeof locator['lineStart'] === 'number' && Number.isInteger(locator['lineStart']) && locator['lineStart'] > 0
      ? locator['lineStart'] : undefined;
    const repository = text(locator['repository']) ?? text(provenance['repository']) ?? repositoryFromTrail;
    const snapshot = text(entry['targetUid']);
    const end = typeof locator['lineEnd'] === 'number' && Number.isInteger(locator['lineEnd']) ? locator['lineEnd'] : line;
    const address = repository === undefined ? entityHref(target)
      : snapshot !== undefined && line !== undefined && end !== undefined && end >= line
        ? retainedSourceAddress(repository, path, line, end, snapshot)
        : sourceAddress(repository, path, line);
    const href = address === undefined ? undefined : base + address + (repository === undefined && line !== undefined ? `#L${line}` : '');
    parts.push({ label: line === undefined ? path : `${path}:${line}`, href });
  }
  // The revision a value was read at: the commit the assertion's own locator carries (ALX-3034), else the commit a
  // page-scope provenance names at its top (a code file's page does).
  const located = evidence.map(entry => text(record(entry['locator'])['commit'])).find(one => one !== undefined);
  const commit = record(provenance['commit']);
  const revision = located ?? text(commit['hash']) ?? text(commit['label']) ?? text(provenance['commit']);
  if (revision !== undefined && (located !== undefined || revision.length <= 40)) {
    const hash = shortHash(revision);
    // A locator's `commit` is the revision itself and states no entity of its own; a page-scope `commit` is an entity
    // the template bound, and it keeps its page.
    const address = located === undefined ? entityHref(commit) : undefined;
    if (hash !== undefined) parts.push({ label: hash, href: address === undefined ? undefined : base + address });
  }
  const source = record(provenance['source']);
  const author = record(provenance['author']);
  const delegation = record(provenance['delegation']);
  const client = text(delegation['client']);
  const authorName = text(author['label']);
  const label = text(source['label']) ?? text(provenance['source']);
  if (client !== undefined && authorName !== undefined && delegation['confirmedBy'] === 'delegated-token') {
    parts.push({ label: translate('knowledge.details.delegatedToken', { client, author: authorName }) });
  } else if (label !== undefined) {
    const delegated = text(author['label']);
    const represents = delegated !== undefined && typeof author['id'] === 'string' && typeof source['id'] === 'string'
      && author['id'] !== source['id'];
    const address = entityHref(source);
    parts.push({
      label: represents ? translate('knowledge.details.representing', { producer: label, author: delegated }) : label,
      href: address === undefined ? undefined : base + address,
    });
  }
  return [...new Map(parts.map(part => [JSON.stringify(part), part])).values()];
}

export function Provenance({ parts, context }: { readonly parts: readonly ProvenancePart[]; readonly context: SectionContext }) {
  return <ProvenanceChip parts={parts} linkProps={href => follow(context.open, href)} />;
}
