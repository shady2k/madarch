import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button.js';
import { FileSource, type SourceToken } from './drawing.js';
import { FileCard, FileCardActions, FileCardBody, FileCardHeader } from './file-card.js';
import { KitNarrow } from './kit-preview.js';
import { SegmentedChoice } from './segmented-choice.js';
import { Metadata, Paragraph, Stack } from './typography.js';

const SOURCE_LINES: readonly (readonly SourceToken[])[] = [
  [{ content: 'CREATE TABLE ', color: 'var(--syntax-keyword)' }, { content: 'products ', color: 'var(--text)' }, { content: '(', color: 'var(--text-secondary)' }],
  [{ content: '  id ', color: 'var(--text)' }, { content: 'uuid PRIMARY KEY,', color: 'var(--syntax-type)' }],
  [{ content: '  folder ', color: 'var(--text)' }, { content: 'text NOT NULL', color: 'var(--syntax-type)' }],
  [{ content: ');', color: 'var(--text-secondary)' }],
];

const meta = {
  title: 'v4/File Card',
  component: FileCard,
  args: {
    'aria-busy': false,
  },
  argTypes: {
    'aria-busy': { control: 'boolean' },
    className: { control: 'text' },
  },
} satisfies Meta<typeof FileCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [view, setView] = useState<'rendered' | 'source'>('rendered');
    return (
      <FileCard {...args}>
        <FileCardHeader>
          <SegmentedChoice
            label="View"
            testId="file-card-view"
            value={view}
            options={[
              { value: 'rendered', label: 'Rendered', testId: 'file-card-rendered' },
              { value: 'source', label: 'Source', testId: 'file-card-source' },
            ]}
            onChange={(next) => { setView(next === 'source' ? 'source' : 'rendered'); }}
          />
          <Metadata>Markdown · 4 lines · 112 B</Metadata>
          <FileCardActions>
            <Button variant="ghost" size="sm">Copy</Button>
            <Button variant="ghost" size="sm">Download</Button>
          </FileCardActions>
        </FileCardHeader>
        <FileCardBody source={view === 'source'}>
          {view === 'source' ? (
            <FileSource lines={SOURCE_LINES} wrap={false} />
          ) : (
            <Stack gap={2}>
              <Paragraph>The file surface frames either rendered documentation or syntax-highlighted source lines.</Paragraph>
            </Stack>
          )}
        </FileCardBody>
      </FileCard>
    );
  },
};

export const SourceCode: Story = {
  render: () => (
    <FileCard>
      <FileCardHeader>
        <Metadata>SQL · 4 lines · 108 B</Metadata>
        <FileCardActions>
          <Button variant="ghost" size="sm" aria-pressed={false}>Wrap lines</Button>
          <Button variant="ghost" size="sm">Copy</Button>
          <Button variant="ghost" size="sm">Download</Button>
        </FileCardActions>
      </FileCardHeader>
      <FileCardBody source>
        <FileSource lines={SOURCE_LINES} wrap={false} />
      </FileCardBody>
    </FileCard>
  ),
};

export const Busy: Story = {
  args: {
    'aria-busy': true,
  },
  render: (args) => (
    <FileCard {...args}>
      <FileCardHeader>
        <Metadata>TypeScript · loading…</Metadata>
        <FileCardActions>
          <Button variant="ghost" size="sm" disabled disabledReason="Reading full file">Copy</Button>
        </FileCardActions>
      </FileCardHeader>
      <FileCardBody source>
        <Metadata role="status">Reading full file…</Metadata>
      </FileCardBody>
    </FileCard>
  ),
};

export const Narrow: Story = {
  render: () => (
    <KitNarrow>
      <FileCard>
        <FileCardHeader>
          <Metadata>SQL · 4 lines</Metadata>
          <FileCardActions>
            <Button variant="ghost" size="sm">Copy</Button>
            <Button variant="ghost" size="sm">Download</Button>
          </FileCardActions>
        </FileCardHeader>
        <FileCardBody source>
          <FileSource lines={SOURCE_LINES} wrap />
        </FileCardBody>
      </FileCard>
    </KitNarrow>
  ),
};
