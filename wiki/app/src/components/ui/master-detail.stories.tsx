import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Badge } from './badge.js';
import { Button } from './button.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './card.js';
import { Input } from './input.js';
import { MasterDetail, type MasterDetailGroup } from './master-detail.js';
import { Paragraph, Stack, Text } from './typography.js';

const GROUPS: readonly MasterDetailGroup[] = [
  { id: 'arch', label: 'Architecture', count: 2 },
  { id: 'code', label: 'Code & data', count: 2 },
  { id: 'proc', label: 'Operations', count: 1 },
];

const ITEMS = [
  { id: 'arch-domain', group: 'arch', title: 'Domain', facet: 'arch' as const, summary: 'Bounded area of product responsibility.' },
  { id: 'arch-service', group: 'arch', title: 'Service', facet: 'arch' as const, summary: 'Runtime component serving an interface.' },
  { id: 'code-table', group: 'code', title: 'Database table', facet: 'code' as const, summary: 'Relational table extracted from schema DDL.' },
  { id: 'code-file', group: 'code', title: 'Source file', facet: 'code' as const, summary: 'Tracked file in a connected repository.' },
  { id: 'proc-run', group: 'proc', title: 'Fill run', facet: 'proc' as const, summary: 'Recorded extraction and synthesis attempt.' },
] as const;

const meta = {
  title: 'v4/Master Detail',
  component: MasterDetail,
  args: {
    groups: GROUPS,
    selected: '',
    allLabel: 'All areas',
    label: 'Knowledge areas',
    panel: null,
    children: null,
    onSelect: (_id: string) => undefined,
  },
  argTypes: {
    selected: { control: 'select', options: ['', 'arch', 'code', 'proc'] },
    allLabel: { control: 'text' },
    label: { control: 'text' },
  },
} satisfies Meta<typeof MasterDetail>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [selected, setSelected] = useState(args.selected);
    const [query, setQuery] = useState('');
    useEffect(() => { setSelected(args.selected); }, [args.selected]);
    const visible = ITEMS.filter((item) => {
      if (selected !== '' && item.group !== selected) return false;
      const needle = query.trim().toLowerCase();
      return needle === '' || item.title.toLowerCase().includes(needle) || item.summary.toLowerCase().includes(needle);
    });
    return (
      <MasterDetail
        {...args}
        selected={selected}
        onSelect={(next) => { setSelected(next); args.onSelect(next); }}
        lead={<Paragraph tone="secondary">Browse entity kinds grouped by area.</Paragraph>}
        panel={
          <>
            <Input
              type="search"
              data-field="search"
              placeholder="Filter kinds"
              aria-label="Filter kinds"
              value={query}
              onInput={(event) => { setQuery(event.currentTarget.value); }}
            />
            <Text small muted>{`${String(visible.length)} of ${String(ITEMS.length)} kinds`}</Text>
            {query !== '' || selected !== '' ? (
              <Button variant="ghost" size="default" onClick={() => { setQuery(''); setSelected(''); }}>Reset</Button>
            ) : null}
          </>
        }
      >
        {visible.length === 0 ? (
          <Paragraph small tone="muted">No kinds match the current filter.</Paragraph>
        ) : (
          <Stack gap={3}>
            {visible.map((item) => (
              <Card key={item.id}>
                <CardHeader>
                  <Stack row align="center" justify="between" gap={2}>
                    <CardTitle>{item.title}</CardTitle>
                    <Badge variant={item.facet}>{item.group}</Badge>
                  </Stack>
                  <CardDescription>{item.summary}</CardDescription>
                </CardHeader>
                <CardContent>
                  <Text small muted>{`Kind id: ${item.id}`}</Text>
                </CardContent>
              </Card>
            ))}
          </Stack>
        )}
      </MasterDetail>
    );
  },
};

export const SelectedGroup: Story = {
  ...Default,
  args: {
    selected: 'code',
  },
};

export const Empty: Story = {
  render: (args) => (
    <MasterDetail
      {...args}
      groups={GROUPS.map((group) => ({ ...group, count: 0 }))}
      panel={<Input type="search" data-field="search" placeholder="Filter kinds" aria-label="Filter kinds" defaultValue="unknown" />}
    >
      <Paragraph small tone="muted">No kinds match the current filter.</Paragraph>
    </MasterDetail>
  ),
};
