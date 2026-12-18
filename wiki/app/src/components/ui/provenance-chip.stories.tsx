import type { ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProvenanceChip } from './provenance-chip.js';

const sourceParts = [{ label: 'Read from' }, { label: 'src/db/schema.sql:12', href: '#source' }];
const assertionParts = [{ label: 'Asserted by' }, { label: 'Schema repository', href: '#repo' }];

const partOptions = { 'Source line': sourceParts, 'Repository assertion': assertionParts };

type ProvenanceChipProps = ComponentProps<typeof ProvenanceChip>;
type ProvenanceChipArgs = Omit<ProvenanceChipProps, 'parts'> & {
  parts: ProvenanceChipProps['parts'] | keyof typeof partOptions;
};

const meta = {
  title: 'v4/Provenance Chip',
  component: ProvenanceChip,
  argTypes: {
    parts: {
      control: 'select',
      options: Object.keys(partOptions),
      mapping: partOptions,
    },
  },
} satisfies Meta<typeof ProvenanceChip>;

export default meta;
type Story = StoryObj<ProvenanceChipArgs>;

export const Default: Story = {
  args: {
    parts: 'Source line',
    linkProps: () => ({}),
  },
  render: ({ parts, ...args }) => (
    <ProvenanceChip {...args} parts={typeof parts === 'string' ? partOptions[parts] : parts} />
  ),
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
