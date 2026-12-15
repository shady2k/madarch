import type { Meta, StoryObj } from '@storybook/react-vite';
import { PageBreadcrumb } from './ui/breadcrumb.js';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs.js';
import { Table, TableBody, TableCell, TableCodeText, TableDateText, TableHead, TableHeader, TableRow } from './ui/table.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { Alert, AlertDescription, AlertTitle } from './ui/alert.js';
import { FileCard, FileCardActions, FileCardBody, FileCardHeader } from './ui/file-card.js';
import { FileSource } from './ui/drawing.js';
import { Metadata, PageHeader, PageHeadline, PageTitle, PageSection, SectionTitle, SmallTitle } from './ui/typography.js';
import { SegmentedChoice } from './ui/segmented-choice.js';
import { Badge } from './ui/badge.js';
import { Skeleton } from './ui/skeleton.js';

const meta = {
  title: 'v4/Screens/Table + Source',
  component: PageSection,
} satisfies Meta<typeof PageSection>;

export default meta;
type Story = StoryObj<typeof meta>;

const columns = [
  ['id', 'uuid', 'gen_random_uuid()', 'PK'],
  ['email', 'text', '—', 'Unique'],
  ['created_at', 'timestamptz', 'now()', '—'],
];

const lines = [
  ['CREATE ', 'TABLE ', 'orders', ' ('],
  ['  id ', 'uuid ', 'PRIMARY KEY', ','],
  ['  email ', 'text ', 'NOT NULL UNIQUE', ','],
  ['  created_at ', 'timestamptz ', 'NOT NULL DEFAULT now()', ''],
  [')', ';', '', ''],
];

function ScreenFrame({ children }: { readonly children: React.ReactNode }) {
  return (
    <div style={{ maxWidth: 1120, margin: '0 auto', display: 'grid', gap: 16 }}>
      <PageHeader>
        <PageBreadcrumb items={[{ label: 'Tables', href: '#tables' }, { label: 'madarch', href: '#db' }, { label: 'orders' }]} label="Breadcrumb" />
        <PageHeadline>
          <PageTitle>orders</PageTitle>
          <Badge variant="outline">table</Badge>
        </PageHeadline>
        <Metadata>madarch · public · 3 columns · 2 indexes</Metadata>
      </PageHeader>
      {children}
    </div>
  );
}

export const TableTab: Story = {
  render: () => (
    <ScreenFrame>
      <Tabs defaultValue="table">
        <TabsList aria-label="Table views">
          <TabsTrigger value="table">Table</TabsTrigger>
          <TabsTrigger value="source">Source</TabsTrigger>
        </TabsList>
        <TabsContent value="table">
          <PageSection>
            <SectionTitle>Columns</SectionTitle>
            <Table stickyHeader>
              <TableHeader>
                <TableRow><TableHead>Column</TableHead><TableHead>Type</TableHead><TableHead>Default</TableHead><TableHead>Key</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {columns.map(([name, type, value, key]) => (
                  <TableRow key={name}>
                    <TableCell primary><TableCodeText>{name}</TableCodeText></TableCell>
                    <TableCell><TableCodeText>{type}</TableCodeText></TableCell>
                    <TableCell><TableDateText>{value}</TableDateText></TableCell>
                    <TableCell>{key === '—' ? <span className="text-muted">—</span> : <Badge variant="outline">{key}</Badge>}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </PageSection>
        </TabsContent>
        <TabsContent value="source">The raw DDL of the table.</TabsContent>
      </Tabs>
    </ScreenFrame>
  ),
};

export const SourceTab: Story = {
  render: () => (
    <ScreenFrame>
      <Tabs defaultValue="source">
        <TabsList aria-label="Table views">
          <TabsTrigger value="table">Table</TabsTrigger>
          <TabsTrigger value="source">Source</TabsTrigger>
        </TabsList>
        <TabsContent value="source">
          <FileCard>
            <FileCardHeader>
              <SmallTitle style={{ margin: 0 }}>schema.sql</SmallTitle>
              <Badge variant="outline">SQL</Badge>
              <FileCardActions>
                <SegmentedChoice options={[{ value: 'rendered', label: 'Rendered', testId: 'story-rendered' }, { value: 'source', label: 'Source', testId: 'story-source' }]} value="source" onChange={() => undefined} label="View" testId="story-view" />
              </FileCardActions>
            </FileCardHeader>
            <FileCardBody source>
              <FileSource wrap lines={lines.map((line) => line.map((content) => ({ content, color: undefined, fontStyle: 0 })))} />
            </FileCardBody>
          </FileCard>
        </TabsContent>
      </Tabs>
    </ScreenFrame>
  ),
};

export const Loading: Story = {
  render: () => (
    <ScreenFrame>
      <Card>
        <CardHeader><CardTitle>Columns</CardTitle></CardHeader>
        <CardContent><Skeleton shape="panel" /><Skeleton shape="line" /></CardContent>
      </Card>
    </ScreenFrame>
  ),
};

export const ErrorState: Story = {
  render: () => (
    <ScreenFrame>
      <Alert variant="problem">
        <AlertTitle>Could not read source</AlertTitle>
        <AlertDescription>The graph holds no text for this file.</AlertDescription>
      </Alert>
    </ScreenFrame>
  ),
};
