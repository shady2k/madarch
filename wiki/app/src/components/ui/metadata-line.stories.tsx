import type { Meta, StoryObj } from '@storybook/react-vite';
import { LinkChip, MetadataLine, StatsStrip } from './metadata-line.js';

const items = [
  { label: 'Repository', value: 'madarch' },
  { label: 'Path', value: 'src/db/schema.sql' },
  { label: 'Language', value: 'SQL' },
];

const meta = {
  title: 'v4/Metadata Line',
  component: MetadataLine,
  argTypes: {
    items: { control: { type: 'select' }, options: ['Repository and path', 'Language'], mapping: { 'Repository and path': items.slice(0, 2), Language: items.slice(2) } },
  },
} satisfies Meta<typeof MetadataLine>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { items } };

export const Line: Story = {
  args: { items },
  render: () => (
    <div style={{ display: 'grid', gap: 12 }}>
      <MetadataLine items={items} />
      <div><LinkChip href="#source">Open source</LinkChip></div>
    </div>
  ),
};

export const Stats: Story = {
  args: { items },
  render: () => <StatsStrip items={[{ label: 'Lines', value: '412' }, { label: 'Tables', value: '18' }, { label: 'Indexes', value: '24' }]} />,
};
