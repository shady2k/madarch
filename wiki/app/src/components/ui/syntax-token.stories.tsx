import type { Meta, StoryObj } from '@storybook/react-vite';
import { SyntaxToken } from './syntax-token.js';

const meta = {
  title: 'v4/Syntax Token',
  component: SyntaxToken,
  argTypes: {
    children: { control: 'text' },
    fontStyle: { control: 'select', options:[0, 1, 2, 3, 4, 5, 6, 7] },
  },
} satisfies Meta<typeof SyntaxToken>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { children: 'CREATE', colors: { color: 'var(--syntax-keyword)' }, fontStyle: 0 } };

export const Tokens: Story = {
  args: { colors: {} },
  render: () => (
    <pre style={{ margin: 0, padding: 16, background: 'var(--surface-code)', borderRadius: 'var(--radius-code)' }}>
      <SyntaxToken colors={{ color: 'var(--syntax-keyword)' }}>CREATE </SyntaxToken>
      <SyntaxToken colors={{ color: 'var(--syntax-type)' }}>TABLE </SyntaxToken>
      <SyntaxToken colors={{ color: 'var(--code-ink)' }}>orders</SyntaxToken>
      <SyntaxToken colors={{ color: 'var(--syntax-comment)' }} fontStyle={1}> -- the order book</SyntaxToken>
    </pre>
  ),
};
