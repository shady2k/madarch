import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { workView } from '../../../../src/graph/work-queue.js';
import { byCodePoint } from '../../../../src/model/order.js';
import { PAGE_ADDRESSES } from '../address.js';
import { writeWork } from './command.js';
import { follow } from './relations.js';
import type { SectionContext } from './types.js';
import { Alert, AlertDescription } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { PageBreadcrumb } from './ui/breadcrumb.js';
import { Button } from './ui/button.js';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { FilterBar } from './ui/filter-bar.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { Textarea } from './ui/textarea.js';
import { Toggle } from './ui/toggle.js';
import {
  DefinitionList, DefinitionRow, DefinitionTerm, DefinitionValue, FieldLabel, Form, InlineGroup,
  Metadata, PageHeader, PageTitle, Paragraph, Stack, TextLink,
} from './ui/typography.js';

type WorkResponse = Awaited<ReturnType<typeof workView>>;
type WorkItem = NonNullable<WorkResponse['item']>;
type WorkSummary = NonNullable<WorkResponse['items']>[number];

function itemAddress(uid: string): string {
  return `/p/work-item?${new URLSearchParams({ workId: uid })}`;
}

function WorkLink({ item, context }: { item: WorkSummary; context: SectionContext }): ReactElement {
  const address = itemAddress(item.uid);
  return <TextLink href={context.base + address} {...follow(context.open, address)}>{item.title} <Metadata>{item.id}</Metadata></TextLink>;
}

function WorkList({ items, context }: { items: readonly WorkSummary[]; context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [ready, setReady] = useState(false);
  const rows = items.filter(item => (!ready || item.ready) && (status === '' || item.status === status)
    && (priority === '' || item.effectivePriority === priority));
  const choices = (values: readonly (string | null)[], label: (value: string) => string) =>
    [{ value: '', label: t('work.any') }, ...[...new Set(values.filter(value => value !== null))].sort(byCodePoint)
      .map(value => ({ value, label: label(value) }))];
  return <>
    <FilterBar>
      <ChoiceMenu labelled testId="work-status" label={t('work.status')} value={status} onChange={setStatus}
        options={choices(items.map(item => item.status), value => t(`work.states.${value}`, { defaultValue: value }))} />
      <ChoiceMenu labelled testId="work-priority" label={t('work.priority')} value={priority} onChange={setPriority}
        options={choices(items.map(item => item.effectivePriority), value => value)} />
      <Toggle pressed={ready} onPressedChange={setReady}>{t('work.ready')}</Toggle>
    </FilterBar>
    {rows.length === 0 ? <Paragraph>{t('work.empty')}</Paragraph> : (
      <Table>
        <TableHeader><TableRow>
          <TableHead>{t('work.task')}</TableHead><TableHead>{t('work.status')}</TableHead><TableHead>{t('work.priority')}</TableHead>
        </TableRow></TableHeader>
        <TableBody>{rows.map(item => <TableRow key={item.uid}>
          <TableCell><WorkLink item={item} context={context} /></TableCell>
          <TableCell>{item.status === null ? null : <Badge status>{t(`work.states.${item.status}`, { defaultValue: item.status })}</Badge>}</TableCell>
          <TableCell>{item.effectivePriority}</TableCell>
        </TableRow>)}</TableBody>
      </Table>
    )}
  </>;
}

function WorkCard({ item, context }: { item: WorkItem; context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const [comment, setComment] = useState('');
  const [writing, setWriting] = useState(false);
  const [failure, setFailure] = useState<string>();
  const busy = writing || context.busy;
  const busyReason = busy ? t('work.waiting') : '';
  const act = async (command: Parameters<typeof writeWork>[1]) => {
    setWriting(true);
    setFailure(undefined);
    try {
      await writeWork(context.base, command);
      if (command.action === 'add-comment') setComment('');
      context.reload({});
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setWriting(false);
    }
  };
  const labelStatus = (status: string) => t(`work.states.${status}`, { defaultValue: status });
  const relations = [
    { relation: 'parent', items: item.parentItem === null ? [] : [item.parentItem] },
    { relation: 'blocks', items: item.blocks },
    { relation: 'blockedBy', items: item.blockedBy },
  ].filter(group => group.items.length !== 0);
  const fields = Object.entries(item.values).filter(([name, value]) => name !== 'title' && name !== 'status' && value != null)
    .sort(([left], [right]) => byCodePoint(left, right));
  return (
    <Stack gap={3}>
      <PageHeader>
        <PageBreadcrumb label={t('work.breadcrumb')} items={[
          { label: t('work.title'), href: context.base + PAGE_ADDRESSES.work, ...follow(context.open, PAGE_ADDRESSES.work) },
          { label: item.id },
        ]} />
        <PageTitle>{item.title}</PageTitle>
        <InlineGroup>
          {item.status === null ? null : <Badge status data-testid="work-item-status">{labelStatus(item.status)}</Badge>}
          {item.effectivePriority === null ? null : <Badge>{item.effectivePriority}</Badge>}
        </InlineGroup>
      </PageHeader>
      {failure === undefined ? null : <Alert variant="problem"><AlertDescription>{failure}</AlertDescription></Alert>}
      <InlineGroup>
        {item.transitions.map(status => (
          <Button key={status} size="default" data-testid={`work-status-to-${status}`} disabled={busy} disabledReason={busyReason} onClick={() => void act({ action: 'status', id: item.uid, status })}>
            {t('work.changeStatus', { status: labelStatus(status) })}
          </Button>
        ))}
        {item.reservation === null
          ? (item.ready ? <Button size="default" disabled={busy} disabledReason={busyReason} onClick={() => void act({ action: 'claim', id: item.uid })}>{t('work.claim')}</Button> : null)
          : <><Metadata>{t('work.holder', { name: item.reservation.holderName ?? item.reservation.holder })}</Metadata>
            <Button size="default" disabled={busy} disabledReason={busyReason} onClick={() => void act({ action: 'release-hold', id: item.reservation!.id })}>{t('work.release')}</Button></>}
      </InlineGroup>
      {item.request === null ? null : <Card>
        <CardHeader><CardTitle>{t('work.request')}</CardTitle></CardHeader>
        <CardContent><Paragraph preserveWhitespace>{item.request.text}</Paragraph></CardContent>
      </Card>}
      {fields.length === 0 && relations.length === 0 ? null : <Card>
        <CardHeader><CardTitle>{t('work.details')}</CardTitle></CardHeader>
        <CardContent><DefinitionList>
          {fields.map(([name, value]) => <DefinitionRow key={name}>
            <DefinitionTerm>{t(`work.fields.${name}`, { defaultValue: name })}</DefinitionTerm>
            <DefinitionValue>{typeof value === 'string' ? value : JSON.stringify(value)}</DefinitionValue>
          </DefinitionRow>)}
          {relations.map(({ relation, items }) => <DefinitionRow key={relation}>
            <DefinitionTerm>{t(`work.relations.${relation}`)}</DefinitionTerm>
            <DefinitionValue><Stack>{items.map(related => <WorkLink key={related.uid} item={related} context={context} />)}</Stack></DefinitionValue>
          </DefinitionRow>)}
        </DefinitionList></CardContent>
      </Card>}
      {!item.canComment && item.comments.length === 0 ? null : <Card>
        <CardHeader><CardTitle>{t('work.comments')}</CardTitle></CardHeader>
        <CardContent>
          {item.comments.map(entry => <Stack key={entry.uid}>
            <Metadata>{[entry.authorName ?? entry.author, entry.at].filter(Boolean).join(' · ')}</Metadata>
            <Paragraph preserveWhitespace>{entry.text}</Paragraph>
          </Stack>)}
          {item.canComment ? <Form onSubmit={event => { event.preventDefault(); void act({ action: 'add-comment', id: item.uid, text: comment }); }}>
            <FieldLabel stacked>{t('work.comment')}<Textarea value={comment} onChange={event => setComment(event.target.value)} /></FieldLabel>
            <Button type="submit" size="default" data-testid="work-post-comment" disabled={busy || comment.trim() === ''} disabledReason={busyReason || t('work.emptyComment')}>{t('work.send')}</Button>
          </Form> : null}
        </CardContent>
      </Card>}
    </Stack>
  );
}

export function WorkSection({ context }: { context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const held = context.data as WorkResponse;
  if (held?.available === false) return <Paragraph>{t('work.unavailable')}</Paragraph>;
  return held?.item != null
    ? <WorkCard key={held.item.uid} item={held.item} context={context} />
    : <WorkList items={held?.items ?? []} context={context} />;
}
