import type { Meta, StoryObj } from '@storybook/react-vite';
import { InlineCode } from './inline-content.js';
import { Blockquote, ReadingContent } from './reading-content.js';
import { BulletList, ListItem, Paragraph, SectionTitle } from './typography.js';

const meta = {
  title: 'v4/Reading Content',
  component: ReadingContent,
  args: {
    compact: false,
    reading: true,
  },
  argTypes: {
    compact: { control: 'boolean' },
    reading: { control: 'boolean' },
    className: { control: 'text' },
  },
} satisfies Meta<typeof ReadingContent>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <ReadingContent {...args}>
      <div className="reading">
        <SectionTitle>Graph invariants</SectionTitle>
        <Paragraph>
          Every entity in the knowledge graph keeps its source evidence and revision provenance in PostgreSQL.
        </Paragraph>
        <BulletList>
          <ListItem>Single graph writer through <InlineCode>src/graph/write.ts</InlineCode></ListItem>
          <ListItem>Isolated <InlineCode>REPEATABLE READ</InlineCode> page snapshots</ListItem>
        </BulletList>
        <Blockquote>
          Claims without verifiable source anchors remain marked as unverified until a fill confirms them.
        </Blockquote>
      </div>
    </ReadingContent>
  ),
};

export const Compact: Story = {
  args: {
    compact: true,
    reading: false,
  },
  render: (args) => (
    <ReadingContent {...args}>
      <div className="reading">
        <Paragraph>Compact markdown rendered inside a table cell or metadata panel.</Paragraph>
        <BulletList>
          <ListItem>Preserves tight list spacing</ListItem>
          <ListItem>Drops outer paragraph margins</ListItem>
        </BulletList>
      </div>
    </ReadingContent>
  ),
};

export const Quote: Story = {
  render: () => (
    <ReadingContent compact>
      <Blockquote>
        The plugin read a file whose language its parser does not know.
      </Blockquote>
    </ReadingContent>
  ),
};
