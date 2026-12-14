import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { setWikiLanguage } from '../i18n.js';
import { DetailsSection } from './details.js';
import type { SectionContext } from './types.js';

test('the journal names the source and the person it represents when their identities differ', async () => {
  await setWikiLanguage('en');
  const person = { id: 'person-id', label: 'Acceptance Person' };
  const agent = { id: 'agent-id', label: 'Local graph agent' };
  const journal = (source: typeof person, delegation?: { client: string; confirmedBy: string }) => {
    const context: SectionContext = {
      section: { id: 'details', alias: 'details', component: 'details', params: {}, on: 'subject', replace: false, line: 1 },
      data: { details: [{ name: 'title', value: 'A note', assertions: [{ selected: true, source, author: person, delegation }] }] },
      language: 'en', base: '', busy: false, variables: {}, reload: () => {}, open: () => {}, renderSection: () => null,
      navigation: { product: 'Sample', groups: [], purposes: [], kinds: [] }, product: 'Sample', pageName: null,
    };
    return renderToStaticMarkup(<DetailsSection context={context} />);
  };
  expect(journal(person)).toContain('>Acceptance Person<');
  expect(journal(agent)).toContain('>Local graph agent on behalf of Acceptance Person<');
  expect(journal(person, { client: 'Editor script', confirmedBy: 'delegated-token' }))
    .toContain('>Editor script on behalf of Acceptance Person (delegated token)<');
});

test('a value-set field reads as the words its template states for the token', async () => {
  await setWikiLanguage('en');
  const context: SectionContext = {
    section: { id: 'details', alias: 'details', component: 'details', params: { values: { status: { in_progress: { en: 'In progress', ru: 'В работе' } } } }, on: 'subject', replace: false, line: 1 },
    data: { details: [{ name: 'status', type: 'value-set-value', value: 'in_progress' }, { name: 'title', type: 'text', value: 'A note' }, { name: 'queue_position', type: 'integer', value: 3 }] },
    language: 'en', base: '', busy: false, variables: {}, reload: () => {}, open: () => {}, renderSection: () => null,
    navigation: { product: 'Sample', groups: [], purposes: [], kinds: [] }, product: 'Sample', pageName: null,
  };
  const markup = renderToStaticMarkup(<DetailsSection context={context} />);
  expect(markup).toContain('>In progress<');
  // A field the template states no words for keeps the value the graph holds, and an integer stays a number.
  expect(markup).toContain('>A note<');
  expect(markup).toContain('>3<');
  await setWikiLanguage('ru');
  expect(renderToStaticMarkup(<DetailsSection context={{ ...context, language: 'ru' }} />)).toContain('>В работе<');
  await setWikiLanguage('en');
});
