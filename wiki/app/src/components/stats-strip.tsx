import { valueAt } from '../../../../src/page-contract/index.js';
import { localized } from './format.js';
import type { SectionContext } from './types.js';
import { StatsStrip } from './ui/metadata-line.js';

export function StatsStripSection({ context }: { readonly context: SectionContext }) {
  const counters = context.section.params['counters'];
  if (!Array.isArray(counters)) return null;
  const formatter = new Intl.NumberFormat(context.language);
  const items = counters.flatMap((counter: { label: unknown; path: string; kind?: string }) => {
    const label = localized(counter.label, context.language);
    const source = valueAt(context.data, counter.path);
    const value = counter.kind === undefined ? source : Array.isArray(source)
      ? (source.find((entry: unknown) => typeof entry === 'object' && entry !== null && (entry as Record<string, unknown>)['kind'] === counter.kind) as Record<string, unknown> | undefined)?.['count']
      : undefined;
    return label === undefined ? [] : [{ label, value: typeof value === 'number' && Number.isFinite(value) ? formatter.format(value) : '—' }];
  });
  return <StatsStrip items={items} />;
}
