/**
 * Every field the graph states of an entity (decision 0036, section 6): the kind's declared fields with the value its
 * sources state, the mark a disputed field wears, and under each value the source that stated it and the place it
 * rests on. A template that names a page's fields narrows this block; a kind with no such template still shows all.
 */
import { type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { at } from './format.js';
import { formatValue, dateOf, localized } from './format.js';
import { Badge } from './ui/badge.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Provenance, provenanceParts } from './provenance.js';
import { InlineGroup, Metadata, Text } from './ui/typography.js';
import { DefinitionList, DefinitionRow, DefinitionTerm, DefinitionValue, Paragraph } from './ui/typography.js';
import type { SectionContext } from './types.js';

interface DetailRow {
  readonly name?: unknown;
  readonly label?: unknown;
  readonly type?: unknown;
  readonly key?: unknown;
  readonly value?: unknown;
  readonly contested?: unknown;
  readonly assertions?: unknown;
}

export function DetailsSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const path = typeof context.section.params['path'] === 'string' ? String(context.section.params['path']) : 'details';
  const held = at(context.data, path);
  const omitEmpty = context.section.params['omitEmpty'] === true;
  // A value-set field holds a token; a template that states the words beside it names them by field and by token, and a
  // token it states none for stays as the graph wrote it.
  const vocabulary = context.section.params['values'] as Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined;
  const stated = (name: string, value: unknown): string | undefined => {
    if (vocabulary === undefined || typeof value !== 'string') return undefined;
    const entry = vocabulary[name];
    if (entry === undefined || !Object.hasOwn(entry, value)) return undefined;
    return localized(entry[value], context.language);
  };
  const rows = (Array.isArray(held) ? held as DetailRow[] : []).filter(row => !omitEmpty || !empty(row.value) || row.contested === true);
  if (rows.length === 0) {
    return <Paragraph data-testid="details-empty">{t('knowledge.details.empty')}</Paragraph>;
  }
  const values = rows.map(row => {
    const name = typeof row.name === 'string' ? row.name : '';
    const assertions = (Array.isArray(row.assertions) ? row.assertions : []) as { selected?: boolean; value?: unknown; source?: { id?: unknown } }[];
    const selected = assertions.find(assertion => assertion.selected === true);
    const primary = provenanceParts(selected, context.base, t);
    const proofKey = JSON.stringify([selected?.source?.id, primary.map(part => JSON.stringify(part)).sort()]);
    const voices = row.contested === true ? assertions.map(assertion => ({
      parts: provenanceParts(assertion, context.base, t),
      value: empty(assertion.value) ? '—' : valueText(assertion.value, typeof row.type === 'string' ? row.type : 'text', context.language),
    })) : [];
    return { row, name, primary, proofKey, voices };
  });
  const sourced = values.filter(value => value.row.contested !== true && value.primary.length > 0);
  const first = sourced[0]?.primary ?? [];
  // One chip above the block states one source for every row under it, so it stands only when every row the graph states
  // rests on that same source: a row it states nothing of wears none of another row's provenance (madarch-47vw.39). A
  // disputed row keeps its own voices and claims no place under the block's chip.
  const agreed = values.filter(value => value.row.contested !== true);
  const shared = first.length > 0 && agreed.every(value => value.primary.length > 0 && value.proofKey === sourced[0]?.proofKey);
  return <>
    {shared ? <InlineGroup><Provenance parts={first} context={context} /></InlineGroup> : null}
    <DefinitionList columns ruled data-testid="details">
      {values.map(({ row, name, primary, voices }) => {
        const words = name.replaceAll('_', ' ').replaceAll('-', ' ');
        const displayLabel = typeof row.label === 'string' && row.label !== ''
          ? row.label
          : words.charAt(0).toLocaleUpperCase(context.language) + words.slice(1);
        const evidence = (shared && row.contested !== true) || (primary.length === 0 && voices.length === 0) ? null : (
          <Disclosure data-testid="detail-source">
            <DisclosureSummary><Metadata>{t('knowledge.details.evidence')}</Metadata></DisclosureSummary>
            {voices.length === 0 ? <Provenance parts={primary} context={context} /> : voices.map(({ parts, value }, index) =>
              <InlineGroup key={index}><Text>{value}</Text><Provenance parts={parts} context={context} /></InlineGroup>)}
          </Disclosure>
        );
        return <DefinitionRow key={name}>
          <DefinitionTerm>
            {displayLabel}
            {row.key === true ? <InlineGroup><Badge variant="key" data-testid="detail-key">{t('knowledge.details.key')}</Badge></InlineGroup> : null}
          </DefinitionTerm>
          <DefinitionValue data-testid="detail-value">
            {empty(row.value) ? <Metadata>—</Metadata>
              : <Text data-testid="detail-text">{stated(name, row.value) ?? valueText(row.value, typeof row.type === 'string' ? row.type : 'text', context.language)}</Text>}
            {row.contested === true
              ? <Alert variant="warning" data-testid="contested"><AlertDescription>{t('knowledge.contested')}</AlertDescription>{evidence}</Alert>
              : evidence}
          </DefinitionValue>
        </DefinitionRow>;
      })}
    </DefinitionList>
  </>;
}

function empty(value: unknown): boolean {
  return value == null || value === '' || (Array.isArray(value) && value.length === 0);
}

/** A value as a reader reads it: a reference by its kind and the key it names, a list one after another, else its format. */
function valueText(value: unknown, type: string, language: string): string {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const held = value as Record<string, unknown>;
    if (typeof held['kind'] === 'string' && typeof held['key'] === 'object' && held['key'] !== null) {
      return `${held['kind']} · ${keyText(held['key'], language)}`;
    }
    return formatValue(value, 'text', language);
  }
  if (Array.isArray(value)) return value.map((one) => valueText(one, type === 'json' ? 'text' : type, language)).join(', ');
  if (type === 'integer' || type === 'number') return formatValue(value, 'number', language);
  if (type === 'date' || type === 'datetime' || type === 'timestamp') return dateOf(value, language) ?? formatValue(value, 'text', language);
  return formatValue(value, 'text', language);
}

/** The parts a key names, one after another: a reference's kind and its own key. */
function keyText(key: unknown, language: string): string {
  if (typeof key !== 'object' || key === null) return formatValue(key, 'text', language);
  return Object.entries(key as Record<string, unknown>)
    .map(([, one]) => valueText(one, 'text', language))
    .filter((one) => one !== '')
    .join(' / ');
}
