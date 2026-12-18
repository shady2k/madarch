import { useState, type ComponentProps } from 'react';
import { ActivityIcon, BookOpenIcon, BoxesIcon, CodeIcon, FolderIcon, KeyRoundIcon, ShieldAlertIcon } from 'lucide-react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { NavigationCount, NavigationGroup, NavigationGroupTrigger, NavigationHeading, NavigationLabel, NavigationLink, NavigationScroll, NavigationSection } from './navigation.js';
import { STACK_LAYOUT, Stack } from './typography.js';

const links = [
  { title: 'Domains', icon: BoxesIcon, facet: 'arch', count: 8 },
  { title: 'Databases', icon: CodeIcon, facet: 'code', count: 3 },
  { title: 'Runs', icon: ActivityIcon, facet: 'proc', count: 12 },
  { title: 'Decisions', icon: KeyRoundIcon, facet: 'key', count: 6 },
  { title: 'Open problems', icon: ShieldAlertIcon, facet: 'attention', count: 2 },
] as const;

function NavigationExample({ initiallyOpen = true }: { readonly initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const [active, setActive] = useState('Databases');
  return (
    <div className="flex h-[420px] w-[240px] bg-chrome">
      <Stack layout={STACK_LAYOUT.navigation}>
        <NavigationScroll aria-label="Pages">
          <NavigationSection>
            <NavigationHeading>Workspace</NavigationHeading>
            <NavigationLink icon={BookOpenIcon} href="#overview" active={active === 'Overview'} onClick={(event) => { event.preventDefault(); setActive('Overview'); }}>
              <NavigationLabel>Overview</NavigationLabel>
            </NavigationLink>
          </NavigationSection>
          <NavigationSection>
            <NavigationHeading>How it works</NavigationHeading>
            <NavigationGroup>
              <NavigationGroupTrigger icon={FolderIcon} open={open} onClick={() => { setOpen(!open); }}>
                <NavigationLabel>Knowledge base</NavigationLabel>
              </NavigationGroupTrigger>
              {open ? links.map(({ title, icon, facet, count }) => (
                <NavigationLink key={facet} icon={icon} depth={1} href={`#${facet}`} active={active === title}
                  onClick={(event) => { event.preventDefault(); setActive(title); }}>
                  <NavigationLabel>{title}</NavigationLabel>
                  <NavigationCount facet={facet}>{count}</NavigationCount>
                </NavigationLink>
              )) : null}
            </NavigationGroup>
          </NavigationSection>
        </NavigationScroll>
      </Stack>
    </div>
  );
}

type NavigationArgs = ComponentProps<typeof NavigationLink> & { initiallyOpen?: boolean };

const meta = {
  title: 'v4/Navigation',
  component: NavigationLink,
  args: { icon: CodeIcon, href: '#databases' },
  argTypes: {
    children: { control: 'text' },
    active: { control: 'boolean' },
    empty: { control: 'boolean' },
    depth: { control: 'select', options: [0, 1, 2] },
    initiallyOpen: { control: 'boolean' },
  },
} satisfies Meta<NavigationArgs>;

export default meta;
type Story = StoryObj<NavigationArgs>;

export const Default: Story = {
  args: { icon: CodeIcon, children: 'Databases', active: true, empty: false, depth: 0 },
  render: ({ children, initiallyOpen: _initiallyOpen, ...args }) => (
    <NavigationLink {...args}><NavigationLabel>{children}</NavigationLabel></NavigationLink>
  ),
};

export const Expanded: Story = {
  args: { icon: CodeIcon, initiallyOpen: true },
  render: ({ initiallyOpen }) => <NavigationExample key={String(initiallyOpen)} initiallyOpen={initiallyOpen} />,
};

export const Collapsed: Story = {
  ...Expanded,
  args: { icon: CodeIcon, initiallyOpen: false },
};
