import type { Meta, StoryObj } from '@storybook/react-vite';
import { Alert, AlertDescription, AlertTitle } from './alert.js';
import { Badge } from './badge.js';
import { PageBreadcrumb } from './breadcrumb.js';
import { Button } from './button.js';
import { Card, CardContent, CardHeader, CardTitle } from './card.js';
import { FileSource } from './drawing.js';
import { FileCard, FileCardActions, FileCardBody, FileCardHeader } from './file-card.js';
import { FilterBar, FilterField, FilterSearchInput } from './filter-bar.js';
import { MetadataLine } from './metadata-line.js';
import { ProvenanceChip } from './provenance-chip.js';
import { Skeleton } from './skeleton.js';
import { SyntaxToken } from './syntax-token.js';
import { Table, TableBody, TableCell, TableEmptyState, TableHead, TableHeader, TableRow, TableSortButton } from './table.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs.js';
import { TechnicalText } from './technical-text.js';
import { Metadata, PageArticle, PageTitle, Stack, TextLink } from './typography.js';

const meta = { title: 'v4/Schema views' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const ddl = [
  [{ content: 'CREATE TABLE', color: 'var(--syntax-keyword)' }, { content: ' accounts (' }],
  [{ content: '  id bigint PRIMARY KEY,' }],
  [{ content: '  email text NOT NULL' }],
  [{ content: ');' }],
];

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
          <FileCard>
            <FileCardHeader>
              <TextLink href="#L1">database.sql</TextLink>
              <Metadata>SQL · 4 lines</Metadata>
              <FileCardActions><Button size="sm">Copy</Button></FileCardActions>
            </FileCardHeader>
            <FileCardBody source><FileSource lines={ddl} wrap /></FileCardBody>
          </FileCard>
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
