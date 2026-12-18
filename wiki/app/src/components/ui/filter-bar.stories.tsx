import type { Meta, StoryObj } from '@storybook/react-vite';
import { FilterBar, FilterCount, FilterField, FilterSearchInput, PaginationBar, PaginationSummary } from './filter-bar.js';
import { Button } from './button.js';

const meta = {
  title: 'v4/Filter Bar',
  component: FilterBar,
  argTypes: {
    compact: { control: 'boolean' },
  },
} satisfies Meta<typeof FilterBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    compact: false,
    children: (
      <>
        <FilterField>Search<FilterSearchInput placeholder="Find a column…" /></FilterField>
        <FilterCount>12 columns</FilterCount>
      </>
    ),
  },
};

export const WithPagination: Story = {
  render: () => (
    <div style={{ maxWidth: 760 }}>
      <FilterBar>
        <FilterField>Search<FilterSearchInput placeholder="Find a column…" /></FilterField>
        <FilterCount>12 columns</FilterCount>
      </FilterBar>
      <PaginationBar>
        <PaginationSummary>Showing 1–10 of 12</PaginationSummary>
        <Button variant="outline" size="sm" disabled disabledReason="First page">Previous</Button>
        <Button variant="outline" size="sm">Next</Button>
      </PaginationBar>
    </div>
  ),
};

export const Compact: Story = {
  render: () => (
    <FilterBar compact>
      <FilterSearchInput placeholder="Filter…" />
      <FilterCount>4 results</FilterCount>
    </FilterBar>
  ),
};
