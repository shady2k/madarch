import type { Meta, StoryObj } from '@storybook/react-vite';
import { Input } from './input.js';
import { SearchContainer, SearchGroupTitle, SearchResultLink, SearchResults } from './search-results.js';
import { Paragraph } from './typography.js';

const meta = {
  title: 'v4/Search Results',
  component: SearchContainer,
  args: {
    className: 'w-full',
  },
  argTypes: {
    className: { control: 'text' },
  },
} satisfies Meta<typeof SearchContainer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <div className="max-w-md pb-64">
      <SearchContainer {...args}>
        <Input type="search" shellSearch aria-label="Search the graph" defaultValue="orders" />
        <SearchResults>
          <SearchGroupTitle>Databases</SearchGroupTitle>
          <SearchResultLink active href="#orders">orders</SearchResultLink>
          <SearchResultLink active={false} href="#order_items">order_items</SearchResultLink>
          <SearchGroupTitle>Source files</SearchGroupTitle>
          <SearchResultLink active={false} href="#order-domain">src/domain/order-validation-and-totals.ts</SearchResultLink>
        </SearchResults>
      </SearchContainer>
    </div>
  ),
};

export const Empty: Story = {
  render: (args) => (
    <div className="max-w-md pb-24">
      <SearchContainer {...args}>
        <Input type="search" shellSearch aria-label="Search the graph" defaultValue="nonexistent" />
        <SearchResults>
          <Paragraph small tone="muted">No matches for “nonexistent”.</Paragraph>
        </SearchResults>
      </SearchContainer>
    </div>
  ),
};

export const ErrorState: Story = {
  render: (args) => (
    <div className="max-w-md pb-24">
      <SearchContainer {...args}>
        <Input type="search" shellSearch aria-label="Search the graph" defaultValue="orders" />
        <SearchResults>
          <Paragraph role="alert" small>Search request failed.</Paragraph>
        </SearchResults>
      </SearchContainer>
    </div>
  ),
};
