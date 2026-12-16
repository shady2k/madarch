import type { Meta, StoryObj } from '@storybook/react-vite';
import { LinkChip, MetadataLine, StatsStrip } from './metadata-line.js';

const meta = {
  title: 'v4/Metadata Line',
  component: MetadataLine,
} satisfies Meta<typeof MetadataLine>;

export default meta;
type Story = StoryObj<typeof meta>;

const items = [
  { label: 'Repository', value: 'madarch' },
  { label: 'Path', value: 'src/db/schema.sql' },
  { label: 'Language', value: 'SQL' },
];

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
