import { useEffect, useState, type ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { retainedSourceAddress } from '../../address.js';
import { SourcePageSection, SourceSection } from '../source.js';
import type { SectionContext } from '../types.js';
import { Alert, AlertDescription, AlertTitle } from './alert.js';
import { Badge } from './badge.js';
import { PageBreadcrumb } from './breadcrumb.js';
import { Button } from './button.js';
import { Card, CardContent, CardHeader, CardTitle } from './card.js';
import { FilterBar, FilterField, FilterSearchInput } from './filter-bar.js';
import { MetadataLine } from './metadata-line.js';
import { ProvenanceChip } from './provenance-chip.js';
import { Skeleton } from './skeleton.js';
import { SyntaxToken } from './syntax-token.js';
import { Table, TableBody, TableCell, TableEmptyState, TableHead, TableHeader, TableRow, TableSortButton } from './table.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs.js';
import { TechnicalText } from './technical-text.js';
import { Metadata, PageArticle, PageTitle, Stack } from './typography.js';

const meta = { title: 'v4/Schema views' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const storyBase = '/__storybook_schema__';
const fullFileBase = storyBase + '/full';
const repository = 'store';
const repositoryKind = 'sample.repository';
const path = 'db/schema.sql';
const evidenceTarget = '00000000-0000-4000-8000-000000000001';
const ddlText = 'CREATE TABLE accounts (\n  id bigint PRIMARY KEY,\n  email text NOT NULL\n);\n';
const sourceAnswer = {
  text: ddlText, blob: 'storybook-blob', language: 'SQL', lines: 4, binary: false, from: 1, complete: true, next: null,
  fileId: null, fileKind: null,
};

/** The source section reads the graph's pinned file text: this fixture answers that one GraphQL query. */
function SourceFixture({ children }: { readonly children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const previous = globalThis.fetch;
    const intercept = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      const full = url.pathname === fullFileBase + '/graphql';
      if (url.origin !== location.origin || (!full && url.pathname !== storyBase + '/graphql')) return previous(input, init);
      const request = new Request(input instanceof Request ? input : url, init);
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const body = await request.json().catch(() => null) as {
        query?: string; variables?: Record<string, unknown>;
      } | null;
      const variables = body?.variables;
      const expectedQuery = full
        ? body?.query?.includes('query Citation(') && variables?.evidenceTarget === undefined && variables?.to === undefined
        : body?.query?.includes('evidenceTarget: $evidenceTarget') && variables?.evidenceTarget === evidenceTarget && variables.to === 4;
      if (!expectedQuery || variables?.repository !== repository || variables.path !== path || variables.from !== 1) {
        return Response.json({ errors: [{ message: 'Expected the retained schema citation' }] });
      }
      return Response.json({ data: { source: sourceAnswer } });
    }, { preconnect: previous.preconnect });
    globalThis.fetch = intercept;
    setReady(true);
    return () => { if (globalThis.fetch === intercept) globalThis.fetch = previous; };
  }, []);
  return ready ? <>{children}</> : null;
}

function sourceContext(): SectionContext {
  return {
    section: {
      id: 'definition', alias: 'definition', component: 'source', on: 'root', line: 1, replace: false,
      params: { openExcerpt: true, assertionsPath: 'nameAssertions', repositoryPath: 'trail', repositoryKind },
    },
    data: {
      trail: [{ kind: repositoryKind, label: repository }],
      nameAssertions: [
        { selected: false, evidence: [] },
        { selected: true, evidence: [{ targetUid: evidenceTarget, locator: { path, lineStart: 1, lineEnd: 4 } }] },
      ],
    },
    variables: {}, base: storyBase, language: 'en', busy: false, open: () => undefined, reload: () => undefined,
    renderSection: () => null, pageName: null, product: 'Sample project', navigation: null,
  };
}

function sourcePageContext(address: URL, open: SectionContext['open']): SectionContext {
  const params = address.searchParams;
  const retained = address.pathname.endsWith('/p/source-evidence');
  return {
    ...sourceContext(),
    base: retained ? storyBase : fullFileBase,
    section: {
      id: 'source', alias: 'source', component: 'source-page', on: 'root', line: 1, replace: false,
      params: {
        repoVariable: 'repo', pathVariable: 'path', lineVariable: 'line',
        ...(retained ? { endVariable: 'end', evidenceVariable: 'evidenceTarget' } : {}),
      },
    },
    variables: {
      repo: params.get('repo'), path: params.get('path'), line: Number(params.get('line')),
      end: Number(params.get('end')), evidenceTarget: params.get('evidenceTarget'),
    },
    open,
  };
}

function SchemaViews({ initial = 'table' }: { readonly initial?: string }) {
  const [source, setSource] = useState<URL | null>(null);
  return (
    <PageArticle onClick={event => {
      if (!(event.target instanceof Element) || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest<HTMLAnchorElement>('a[href]');
      if (link === null) return;
      const address = new URL(link.href);
      if (address.origin !== location.origin || address.pathname !== storyBase + '/p/source-evidence') return;
      event.preventDefault();
      setSource(address);
    }}>
      <PageBreadcrumb label="Breadcrumb" items={[
        { label: 'Databases', href: '#databases' }, { label: 'Store', href: '#store' }, { label: 'accounts' },
      ]} />
      <PageTitle>accounts</PageTitle>
      <MetadataLine items={[{ label: 'Schema', value: 'public' }]}>
        <ProvenanceChip parts={[{ label: 'db/schema.sql:1', href: storyBase + retainedSourceAddress(repository, path, 1, 4, evidenceTarget) }]} linkProps={() => ({})} />
      </MetadataLine>
      <Tabs defaultValue={initial} hidden={source !== null}>
        <TabsList aria-label="Schema views">
          <TabsTrigger value="table">Table</TabsTrigger>
          <TabsTrigger value="source">Source</TabsTrigger>
        </TabsList>
        <TabsContent value="table">
          <Table stickyHeader>
            <TableHeader>
              <TableRow><TableHead>Column</TableHead><TableHead>Type</TableHead><TableHead>Constraints</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              <TableRow><TableCell>id</TableCell><TableCell>bigint</TableCell><TableCell><Badge>Primary key</Badge></TableCell></TableRow>
              <TableRow><TableCell>email</TableCell><TableCell>text</TableCell><TableCell><Badge>Not null</Badge></TableCell></TableRow>
            </TableBody>
          </Table>
        </TabsContent>
        <TabsContent value="source">
          <SourceSection context={sourceContext()} />
        </TabsContent>
      </Tabs>
      {source !== null && <Stack grid gap={4}>
        <Button variant="outline" fit onClick={() => setSource(null)}>Back to schema</Button>
        <SourcePageSection context={sourcePageContext(source, href => setSource(new URL(href, location.href)))} />
      </Stack>}
    </PageArticle>
  );
}

export const TableAndSource: Story = { render: () => <SourceFixture><SchemaViews /></SourceFixture> };
export const SourceSelected: Story = { render: () => <SourceFixture><SchemaViews initial="source" /></SourceFixture> };
export const States: Story = {
  render: () => (
    <Stack grid gap={4}>
      <FilterBar>
        <FilterField>Column<FilterSearchInput defaultValue="address" /></FilterField>
        <Button variant="outline" size="sm">Find</Button>
      </FilterBar>
      <TableEmptyState title="No matching columns" description="Clear the filter to see all columns." />
      <Card>
        <CardHeader><CardTitle>Definition</CardTitle></CardHeader>
        <CardContent><Metadata role="status">Loading source…</Metadata><Skeleton shape="panel" /></CardContent>
      </Card>
      <Alert variant="problem"><AlertTitle>Source unavailable</AlertTitle><AlertDescription>The source revision could not be read.</AlertDescription></Alert>
      <Alert variant="warning"><AlertTitle>Incomplete schema</AlertTitle><AlertDescription>One statement could not be read.</AlertDescription></Alert>
      <TechnicalText surface><SyntaxToken colors={{ color: 'var(--syntax-comment)' }} fontStyle={1}>-- Original definition</SyntaxToken></TechnicalText>
      <TableSortButton disabled disabledReason="No rows to sort">Sort by name</TableSortButton>
    </Stack>
  ),
};
