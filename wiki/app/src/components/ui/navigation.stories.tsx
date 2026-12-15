import { useState } from 'react';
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

const meta = {
  title: 'v4/Navigation',
  component: NavigationExample,
} satisfies Meta<typeof NavigationExample>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Expanded: Story = {};
export const Collapsed: Story = { args: { initiallyOpen: false } };
