/**
 * The catalogue's dependency graph (madarch-64o5.124): the kinds the product declares, each an entity that stands
 * after the kinds it needs filled first. The section reads the catalogue's own `derivesFrom` links from the template's
 * GraphQL answer and draws them with the kit's Mermaid picture, so no page names a kind or lays a node out by hand.
 */
import { useTranslation } from 'react-i18next';
import { useMemo, useState, type ReactElement } from 'react';
import { InlineGroup, Metadata, Paragraph, Stack } from './ui/typography.js';
import { Button } from './ui/button.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { MermaidPane } from './diagram-panes/mermaid-pane.js';
import type { MermaidAnswer } from './diagram-types.js';
import type { SectionContext } from './types.js';

import { catalogueAreas, describeGraph, focusedGraph, type DependenciesAnswer } from './dependency-graph.js';

export function DependenciesSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const focus = context.section.params['focus'] === true;
  const areas = useMemo(() => focus ? undefined : catalogueAreas((context.data ?? {}) as DependenciesAnswer), [context.data, focus]);
  const [selection, setSelection] = useState({ area: '', page: 0 });
  const area = areas?.has(selection.area) ? selection.area : areas?.keys().next().value ?? '';
  const pages = areas?.get(area) ?? [];
  const page = Math.max(0, Math.min(selection.page, pages.length - 1));
  const graph = focus ? focusedGraph((context.data ?? {}) as DependenciesAnswer) : pages[page];
  if (graph === undefined || graph.nodes.length === 0) return <Paragraph data-testid="dependencies-empty">{t('knowledge.dependencies.none')}</Paragraph>;
  const { source, kinds, layers } = describeGraph(graph);
  const groups = context.navigation?.groups;
  return (
    <Stack data-testid="dependencies-graph">
      {areas !== undefined && (areas.size > 1 || pages.length > 1) ? (
        <InlineGroup>
          {areas.size > 1 ? (
            <ChoiceMenu
              label={t('catalogue.area')}
              value={area}
              options={[...areas.keys()].map((id) => {
                const labels = groups?.find((group) => group.name === id)?.labels;
                return { value: id, label: id === '' ? t('knowledge.groupOther') : labels?.[context.language] ?? labels?.['en'] ?? id };
              })}
              onChange={(next) => setSelection({ area: next, page: 0 })}
              testId="dependencies-area"
            />
          ) : null}
          {pages.length > 1 ? (
            <>
              <Button variant="default" size="default" disabled={page === 0} disabledReason="" onClick={() => setSelection({ area, page: page - 1 })} data-testid="dependencies-previous">{t('knowledge.dependencies.previous')}</Button>
              <Metadata aria-live="polite">{t('knowledge.dependencies.page', { page: page + 1, pages: pages.length })}</Metadata>
              <Button variant="default" size="default" disabled={page === pages.length - 1} disabledReason="" onClick={() => setSelection({ area, page: page + 1 })} data-testid="dependencies-next">{t('knowledge.dependencies.next')}</Button>
            </>
          ) : null}
        </InlineGroup>
      ) : null}
      <Metadata data-testid="dependencies-count">{t('knowledge.dependencies.count', { kinds, layers })}</Metadata>
      <MermaidPane key={`${area}:${page}`} answer={{ source } as MermaidAnswer} open={context.open} />
    </Stack>
  );
}
