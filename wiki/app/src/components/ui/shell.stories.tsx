import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { FrameNavigation, FrameToolbar, PhoneNavigation } from '../../frame.js';
import { i18n, normalizeLanguage, setWikiLanguage, type WikiLanguage } from '../../i18n.js';
import type { Navigation } from '../../client.js';
import { ShellContent, ShellDocument, ShellFixed, ShellMain, ShellRow, ShellScroll, ShellSidebar } from './shell.js';
import { STACK_LAYOUT, Stack } from './typography.js';

const productName = 'Northwind Knowledge Base';

const navigation: Navigation = {
  product: productName,
  purposes: [],
  groups: [
    { name: 'architecture', labels: { en: 'Architecture' }, short: null, open: true, parent: null },
    { name: 'code', labels: { en: 'Code and interfaces' }, short: null, open: true, parent: null },
  ],
  kinds: [
    { kind: 'architecture.services', one: 'Service', many: 'Services', definition: null, taken: true, authored: false, group: 'architecture', nav: null, count: 8, entryId: 'services', purpose: null, audience: null },
    { kind: 'code.database-example', one: 'Database', many: 'Databases', definition: null, taken: true, authored: false, group: 'code', nav: null, count: 3, entryId: 'databases', purpose: null, audience: null },
  ],
};

function ShellExample({ initiallyCollapsed = false }: { readonly initiallyCollapsed?: boolean }) {
  const [collapsed, setCollapsed] = useState(initiallyCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [path, setPath] = useState('/');
  const [role, setRole] = useState('everything');
  const [language, setLanguage] = useState<WikiLanguage>(() => normalizeLanguage(i18n.resolvedLanguage ?? i18n.language));
  useEffect(() => {
    const update = (next: string): void => { setLanguage(normalizeLanguage(next)); };
    i18n.on('languageChanged', update);
    update(i18n.resolvedLanguage ?? i18n.language);
    return () => { i18n.off('languageChanged', update); };
  }, []);
  const open = (address: string) => { setPath(address); setMobileOpen(false); };
  const sidebar = <FrameNavigation navigation={navigation} base="" path={path} open={open} tasks={{ home: path === '/', frame: null }} role={role} problemsOpen={2} />;
  return (
    <Stack layout={STACK_LAYOUT.shell} className="fixed inset-0">
      <ShellFixed>
        <FrameToolbar
          base="" language={language} role={role} roles={['everything', 'developer']} navigation={navigation}
          busy={false} menu={<PhoneNavigation open={mobileOpen} onOpenChange={setMobileOpen}>{sidebar}</PhoneNavigation>}
          open={open} run={{ live: false, run: null }} products={[{ name: productName, folder: 'northwind' }]}
          currentProduct="northwind" revision="a4c82f3918de" sidebarCollapsed={collapsed}
          onToggleSidebar={() => { setCollapsed((value) => !value); }} onLanguage={(next) => { setLanguage(next); void setWikiLanguage(next); }} onRole={setRole}
          onReload={() => { open('/'); }}
        />
      </ShellFixed>
      <ShellRow>
        <ShellSidebar id="app-nav" aria-label="Document navigation" hidden={collapsed}>
          <Stack layout={STACK_LAYOUT.navigation}>{sidebar}</Stack>
        </ShellSidebar>
        <ShellMain>
          <ShellScroll>
            <ShellDocument>
              <ShellContent className="reading">
                <h1>Northwind Knowledge Base</h1>
                <p>Browse the product’s domains, services, source documents, and decisions.</p>
              </ShellContent>
            </ShellDocument>
          </ShellScroll>
        </ShellMain>
      </ShellRow>
    </Stack>
  );
}

const meta = {
  title: 'v4/Shell',
  component: ShellExample,
  argTypes: {
    initiallyCollapsed: { control: 'boolean' },
  },
  parameters: {
    viewport: {
      options: {
        desktop: { name: 'Desktop (1440 px)', styles: { width: '1440px', height: '900px' } },
        phone: { name: 'Phone (390 px)', styles: { width: '390px', height: '844px' } },
      },
    },
  },
} satisfies Meta<typeof ShellExample>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { initiallyCollapsed: false },
  render: (args) => <ShellExample key={String(args.initiallyCollapsed)} {...args} />,
};

export const Desktop: Story = {
  globals: { viewport: { value: 'desktop', isRotated: false } },
};
export const Collapsed: Story = { args: { initiallyCollapsed: true } };
export const Phone: Story = {
  globals: { viewport: { value: 'phone', isRotated: false } },
};
