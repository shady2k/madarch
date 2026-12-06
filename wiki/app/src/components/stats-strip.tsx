import { valueAt } from '../../../../src/page-contract/index.js';
import { localized } from './format.js';
import type { SectionContext } from './types.js';
import { StatsStrip } from './ui/metadata-line.js';

export function StatsStripSection({ context }: { readonly context: SectionContext }) {
  const counters = context.section.params['counters'];
  if (!Array.isArray(counters)) return null;
  const formatter = new Intl.NumberFormat(context.language);
  const items = counters.flatMap((counter: { label: unknown; path: string }) => {
    const label = localized(counter.label, context.language);
    const value = valueAt(context.data, counter.path);
    return label === undefined ? [] : [{ label, value: typeof value === 'number' && Number.isFinite(value) ? formatter.format(value) : '—' }];
  });
  return <StatsStrip items={items} />;
}
