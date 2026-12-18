import type { Meta, StoryObj } from '@storybook/react-vite';
import { InlineCode, Strong } from './inline-content.js';
import { Paragraph } from './typography.js';

const meta = {
  title: 'v4/Inline Content',
  component: InlineCode,
  args: {
    children: 'const value = 1;',
  },
  argTypes: {
    children: { control: 'text' },
    className: { control: 'text' },
  },
} satisfies Meta<typeof InlineCode>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const StrongText: Story = {
  render: () => <Strong>Authoritative revision</Strong>,
};

export const InSentence: Story = {
  render: () => (
    <Paragraph>
      Use <Strong>strong emphasis</Strong> beside <InlineCode>madarch work list --ready</InlineCode> in technical text.
    </Paragraph>
  ),
};

export const LongIdentifier: Story = {
  render: () => (
    <div className="max-w-xs border border-dashed border-line p-2">
      <InlineCode>src/graph/alx-4529-shared-repository-evidence-resolution.ts</InlineCode>
    </div>
  ),
};
