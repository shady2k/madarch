import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProvenanceChip } from './provenance-chip.js';

const sourceParts = [{ label: 'Read from' }, { label: 'src/db/schema.sql:12', href: '#source' }];
const assertionParts = [{ label: 'Asserted by' }, { label: 'Schema repository', href: '#repo' }];

const meta = {
  title: 'v4/Provenance Chip',
  component: ProvenanceChip,
  argTypes: {
    parts: {
      control: 'select',
      options: ['Source line', 'Repository assertion'],
      mapping: { 'Source line': sourceParts, 'Repository assertion': assertionParts },
    },
  },
} satisfies Meta<typeof ProvenanceChip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    parts: sourceParts,
    linkProps: () => ({}),
  },
};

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
