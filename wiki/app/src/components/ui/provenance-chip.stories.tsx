import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProvenanceChip } from './provenance-chip.js';

const meta = {
  title: 'v4/Provenance Chip',
  component: ProvenanceChip,
} satisfies Meta<typeof ProvenanceChip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Recorded: Story = {
  args: {
    parts: [
      { label: 'Asserted by' },
      { label: 'Schema repository', href: '#repo' },
      { label: 'src/db/schema.sql:12', href: '#line' },
    ],
    linkProps: () => ({}),
  },
};
