import type { Meta, StoryObj } from '@storybook/react-vite';
import { Badge } from './badge.js';
import type { Facet } from './facets.js';

const meta = {
  title: 'v4/Badge',
  component: Badge,
  args: {
    children: 'Active',
  },
  argTypes: {
    children: { control: 'text' },
    status: { control: 'boolean' },
    variant: { control: 'select', options: ['outline', 'solid', 'neutral', 'arch', 'code', 'proc', 'key', 'attention'] },
  },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { variant: 'outline', status: false } };

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Badge variant="outline">Outline</Badge>
      <Badge variant="solid">Solid</Badge>
      <Badge variant="neutral">Neutral</Badge>
      <Badge variant="solid" status>Status</Badge>
    </div>
  ),
};

const facets: readonly { facet: Facet; label: string }[] = [
  { facet: 'arch', label: 'Architecture' },
  { facet: 'code', label: 'Code' },
  { facet: 'proc', label: 'Process' },
  { facet: 'key', label: 'Key' },
  { facet: 'attention', label: 'Attention' },
];

export const Facets: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      {facets.map(({ facet, label }) => <Badge key={facet} variant={facet}>{label}</Badge>)}
    </div>
  ),
};

export const Metadata: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Badge variant="neutral">sha:3a9b755</Badge>
      <Badge variant="neutral">entity:orders</Badge>
      <Badge variant="neutral">code.file</Badge>
      <Badge variant="outline">outline</Badge>
      <Badge variant="solid">selected</Badge>
    </div>
  ),
};
