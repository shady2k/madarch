import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConnection } from '../connection.js';
import { command, isOffline, useCommandRead } from './command.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Button } from './ui/button.js';
import { Checkbox } from './ui/checkbox.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { DateTimeField } from './ui/date-time-field.js';
import { Input } from './ui/input.js';
import { InlineCode } from './ui/inline-content.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { FieldLabel, InlineGroup, Paragraph, Stack } from './ui/typography.js';

const tokenPath = '/api/access-tokens';
const actions = ['read', 'create', 'update', 'delete'] as const;
type Action = typeof actions[number];
type Product = 'current' | 'all';
type Token = {
  id: string;
  name: string;
  rights: { actions: Action[]; product: string | null; kinds: string[] | null };
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
};
type Tokens = { data: Token[]; catalogueKinds: string[] };

function toggle<T>(held: T[], item: T, selected: boolean): T[] {
  return selected ? [...held, item] : held.filter(value => value !== item);
}

export function AccessSettings({ base }: { readonly base: string }) {
  const { t, i18n } = useTranslation();
  const connection = useConnection();
  const tokens = useCommandRead<Tokens>(`access-tokens:${base}`, signal => command(base, tokenPath, { signal }));
  const [name, setName] = useState('');
  const [product, setProduct] = useState<Product>('current');
  const [selectedActions, setActions] = useState<Action[]>([]);
  const [selectedKinds, setKinds] = useState<string[]>([]);
  const [allKinds, setAllKinds] = useState(true);
  const [expiry, setExpiry] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const disabledReason = connection.offline ? t('connection.actionsDisabled') : working ? t('settings.access.working') : null;
  const valid = name.trim() !== '' && Date.parse(expiry) > Date.now() && selectedActions.length > 0 &&
    (allKinds || selectedKinds.length > 0);
  const date = (value: string | null) => value === null ? t('settings.access.none') : new Date(value).toLocaleString(i18n.language);
  const report = (failure: unknown) => {
    if (!isOffline(failure)) setError(failure instanceof Error ? failure.message : String(failure));
  };

  async function create() {
    if (!valid || disabledReason !== null) return;
    setWorking(true);
    setError(null);
    setSecret(null);
    try {
      const issued = await command<{ token: string }>(base, tokenPath, {
        method: 'POST', body: JSON.stringify({
          name, productScope: product, actions: selectedActions, expiresAt: expiry,
          ...(allKinds ? {} : { kinds: selectedKinds }),
        }),
      });
      setSecret(issued.token);
      setName('');
      tokens.reload();
    } catch (failure) { report(failure); }
    finally { setWorking(false); }
  }

  async function revoke(id: string) {
    if (disabledReason !== null) return;
    setWorking(true);
    setError(null);
    try {
      await command(base, tokenPath + '/' + encodeURIComponent(id), { method: 'DELETE' });
      tokens.reload();
    } catch (failure) { report(failure); }
    finally { setWorking(false); }
  }

  return (
    <Stack gap={3}>
      {tokens.data === null ? null : <Table>
        <TableHeader><TableRow>
          <TableHead>{t('settings.access.name')}</TableHead>
          <TableHead>{t('settings.access.product')}</TableHead>
          <TableHead>{t('settings.access.actions')}</TableHead>
          <TableHead>{t('settings.access.kinds')}</TableHead>
          <TableHead>{t('settings.access.expiry')}</TableHead>
          <TableHead>{t('settings.access.lastUse')}</TableHead>
          <TableHead>{t('settings.access.revocation')}</TableHead>
        </TableRow></TableHeader>
        <TableBody>{tokens.data.data.map(token => <TableRow key={token.id}>
          <TableCell>{token.name}</TableCell>
          <TableCell>{token.rights.product ?? t('settings.access.allProducts')}</TableCell>
          <TableCell>{token.rights.actions.map(action => t(`settings.access.action.${action}`)).join(', ')}</TableCell>
          <TableCell>{token.rights.kinds?.join(', ') ?? t('settings.access.allKinds')}</TableCell>
          <TableCell>{date(token.expiresAt)}</TableCell>
          <TableCell>{date(token.lastUsedAt)}</TableCell>
          <TableCell>{token.revokedAt === null
            ? <Button variant="outline" size="default" disabled={disabledReason !== null} disabledReason={disabledReason ?? ''} onClick={() => void revoke(token.id)}>{t('settings.access.revoke')}</Button>
            : date(token.revokedAt)}</TableCell>
        </TableRow>)}</TableBody>
      </Table>}
      <FieldLabel stacked small>{t('settings.access.name')}
        <Input value={name} maxLength={120} onInput={event => setName(event.currentTarget.value)} />
      </FieldLabel>
      <ChoiceMenu label={t('settings.access.product')} labelled value={product}
        onChange={value => setProduct(value === 'all' ? 'all' : 'current')}
        options={[{ value: 'current', label: t('settings.access.currentProduct') }, { value: 'all', label: t('settings.access.allProducts') }]} />
      <Paragraph small>{t('settings.access.actions')}</Paragraph>
      <InlineGroup gap={3}>
        {actions.map(action => <FieldLabel key={action} small>
          <Checkbox checked={selectedActions.includes(action)} onCheckedChange={value => setActions(held => toggle(held, action, value === true))} />
          {t(`settings.access.action.${action}`)}
        </FieldLabel>)}
      </InlineGroup>
      <FieldLabel small>
        <Checkbox checked={allKinds} onCheckedChange={value => setAllKinds(value === true)} />
        {t('settings.access.allKinds')}
      </FieldLabel>
      {allKinds ? null : <Stack gap={1}>{tokens.data?.catalogueKinds.map(kind => <FieldLabel key={kind} small>
        <Checkbox checked={selectedKinds.includes(kind)} onCheckedChange={value => setKinds(held => toggle(held, kind, value === true))} />
        {kind}
      </FieldLabel>)}</Stack>}
      <Stack gap={1}>
        <Paragraph small>{t('settings.access.expiry')}</Paragraph>
        <DateTimeField label={t('settings.access.expiry')} value={expiry} onChange={setExpiry} locale={i18n.language}
          labels={{
            none: t('settings.access.none'), title: t('logs.dateTime.title'), clear: t('logs.dateTime.clear'),
            done: t('logs.dateTime.done'), hour: t('logs.dateTime.hour'), minute: t('logs.dateTime.minute'),
            second: t('logs.dateTime.second'), previous: t('logs.dateTime.previous'), next: t('logs.dateTime.next'),
            close: t('logs.dateTime.close'),
          }} />
      </Stack>
      <Button variant="default" size="default" disabled={disabledReason !== null || !valid}
        disabledReason={disabledReason ?? t('settings.access.required')} onClick={() => void create()}>{t('settings.access.create')}</Button>
      {secret === null ? null : <Alert variant="warning">
        <AlertDescription>
          <Paragraph>{t('settings.access.once')}</Paragraph>
          <Paragraph><InlineCode>{secret}</InlineCode></Paragraph>
          <Button variant="outline" size="default" onClick={() => setSecret(null)}>{t('settings.access.dismiss')}</Button>
        </AlertDescription>
      </Alert>}
      {error ?? tokens.error ? <Paragraph role="alert">{error ?? tokens.error}</Paragraph> : null}
    </Stack>
  );
}
