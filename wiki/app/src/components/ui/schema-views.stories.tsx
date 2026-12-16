import { useEffect, useState, type ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { SourceSection } from '../source.js';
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
      if (url.origin !== location.origin || url.pathname !== storyBase + '/graphql') return previous(input, init);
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
      params: { path: 'citation', urlPath: 'url' },
    },
    data: { citation: { repository: 'store', path: 'db/schema.sql', lineStart: 1, lineEnd: 4 } },
    variables: {}, base: storyBase, language: 'en', busy: false, open: () => undefined, reload: () => undefined,
    renderSection: () => null, pageName: null, product: 'Sample project', navigation: null,
  };
}

function SchemaViews({ initial = 'table' }: { readonly initial?: string }) {
  return (
    <PageArticle>
      <PageBreadcrumb label="Breadcrumb" items={[
        { label: 'Databases', href: '#databases' }, { label: 'Store', href: '#store' }, { label: 'accounts' },
      ]} />
      <PageTitle>accounts</PageTitle>
      <MetadataLine items={[{ label: 'Schema', value: 'public' }]}>
        <ProvenanceChip parts={[{ label: 'database.sql', href: '#L1' }]} linkProps={() => ({})} />
      </MetadataLine>
      <Tabs defaultValue={initial}>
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
          <SourceFixture>
            <SourceSection context={sourceContext()} />
          </SourceFixture>
        </TabsContent>
      </Tabs>
    </PageArticle>
  );
}

export const TableAndSource: Story = { render: () => <SchemaViews /> };
export const SourceSelected: Story = { render: () => <SchemaViews initial="source" /> };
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
