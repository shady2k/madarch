import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ResponsiveContents, TableOfContents, type ContentsItem } from './table-of-contents.js';
import { PageSection, Paragraph, SectionTitle, Stack } from './typography.js';

const ITEMS: readonly ContentsItem[] = [
  { id: 'overview', label: 'Overview' },
  {
    id: 'schema',
    label: 'Schema',
    children: [
      { id: 'tables', label: 'Tables' },
      { id: 'indexes', label: 'Indexes' },
    ],
  },
  { id: 'decisions', label: 'Recorded decisions' },
];

const meta = {
  title: 'v4/Table Of Contents',
  component: TableOfContents,
  args: {
    title: 'On this page',
    items: ITEMS,
    activeId: 'overview',
  },
  argTypes: {
    title: { control: 'text' },
    activeId: { control: 'select', options: ['overview', 'schema', 'tables', 'indexes', 'decisions'] },
    className: { control: 'text' },
  },
  parameters: {
    viewport: {
      options: {
        desktop: { name: 'Desktop (1440 px)', styles: { width: '1440px', height: '900px' } },
        phone: { name: 'Phone (390 px)', styles: { width: '390px', height: '844px' } },
      },
    },
  },
} satisfies Meta<typeof TableOfContents>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [activeId, setActiveId] = useState(args.activeId);
    useEffect(() => { setActiveId(args.activeId); }, [args.activeId]);
    return (
      <TableOfContents
        {...args}
        activeId={activeId}
        onNavigate={(id) => {
          setActiveId(id);
          args.onNavigate?.(id);
        }}
      />
    );
  },
};

export const Responsive: Story = {
  render: (args) => (
    <Stack layout="catalogue">
      <Stack gap={4}>
        <PageSection id="overview">
          <SectionTitle>Overview</SectionTitle>
          <Paragraph>Primary schema summary for the product store.</Paragraph>
        </PageSection>
        <PageSection id="schema">
          <SectionTitle>Schema</SectionTitle>
          <Paragraph>Tables and indexes extracted from migration scripts.</Paragraph>
        </PageSection>
        <PageSection id="tables">
          <SectionTitle>Tables</SectionTitle>
          <Paragraph>Columns, primary keys and foreign-key relations.</Paragraph>
        </PageSection>
        <PageSection id="indexes">
          <SectionTitle>Indexes</SectionTitle>
          <Paragraph>Unique and filtered indexes across the tables.</Paragraph>
        </PageSection>
        <PageSection id="decisions">
          <SectionTitle>Recorded decisions</SectionTitle>
          <Paragraph>Architectural decisions linked to this schema.</Paragraph>
        </PageSection>
      </Stack>
      <ResponsiveContents title={args.title} items={args.items} />
    </Stack>
  ),
};

export const Narrow: Story = {
  ...Responsive,
  globals: { viewport: { value: 'phone', isRotated: false } },
};
