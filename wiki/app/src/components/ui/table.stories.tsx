import type { Meta, StoryObj } from '@storybook/react-vite';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableMutedDash, TablePrimaryLink, TableCodeText, TableDateText, TableEmptyState } from './table.js';

const meta = {
  title: 'v4/Table',
  component: Table,
  argTypes: {
    layout: { control: 'select', options:['auto', 'fixed'] },
    density: { control: 'select', options:['default', 'compact'] },
    stickyHeader: { control: 'boolean' },
    narrow: { control: 'boolean' },
  },
} satisfies Meta<typeof Table>;

export default meta;
type Story = StoryObj<typeof meta>;

const rows = [
  { name: 'id', type: 'uuid', null: 'no', default: 'gen_random_uuid()' },
  { name: 'email', type: 'text', null: 'no', default: '—' },
  { name: 'created_at', type: 'timestamptz', null: 'no', default: 'now()' },
];

export const Default: Story = {
  args: { layout: 'auto', density: 'default', stickyHeader: true, narrow: false },
  render: (args) => (
    <Table {...args}>
      <TableHeader>
        <TableRow>
          <TableHead>Column</TableHead>
          <TableHead>Type</TableHead>
          <TableHead>Nullable</TableHead>
          <TableHead>Default</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.name}>
            <TableCell primary><TableCodeText>{row.name}</TableCodeText></TableCell>
            <TableCell><TableCodeText>{row.type}</TableCodeText></TableCell>
            <TableCell>{row.null === 'no' ? 'no' : <TableMutedDash />}</TableCell>
            <TableCell><TableDateText>{row.default}</TableDateText></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ),
};

export const CompactWithLinks: Story = {
  render: () => (
    <Table density="compact">
      <TableHeader>
        <TableRow>
          <TableHead>Table</TableHead>
          <TableHead>Rows</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow><TableCell primary><TablePrimaryLink href="#users">users</TablePrimaryLink></TableCell><TableCell numeric>1,204</TableCell></TableRow>
        <TableRow><TableCell primary><TablePrimaryLink href="#orders">orders</TablePrimaryLink></TableCell><TableCell numeric>38,910</TableCell></TableRow>
      </TableBody>
    </Table>
  ),
};

export const Empty: Story = {
  render: () => (
    <Table>
      <TableHeader>
        <TableRow><TableHead>Column</TableHead><TableHead>Type</TableHead></TableRow>
      </TableHeader>
      <TableBody>
        <TableRow><TableCell colSpan={2}><TableEmptyState title="No columns" description="No columns are recorded for this table." /></TableCell></TableRow>
      </TableBody>
    </Table>
  ),
};
