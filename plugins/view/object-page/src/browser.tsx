import { useEffect, useRef, useState, type ReactElement } from "react";
import { hashHref, record, text, type ObjectPage } from "@madarch/contract-ui";
import {
  Alert,
  AlertDescription,
  PageHeader,
  PageTitle,
  Paragraph,
  Preformatted,
  SectionTitle,
  Stack,
  TextLink,
} from "@madarch/ui-primitives";

type Detail = NonNullable<ObjectPage["metadata"]["detail"]>;

function DomSlot({ create }: { readonly create: () => HTMLElement }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(create());
  }, [create]);
  return <div ref={ref} />;
}

function FieldSection({
  name,
  value,
  format,
  renderBlock,
}: {
  name: string;
  value: unknown;
  format?: string;
  renderBlock: ObjectPage["renderBlock"];
}): ReactElement {
  return (
    <section className="record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4">
      <Stack gap={1}>
        <SectionTitle>{name}</SectionTitle>
        {format && typeof value === "string" ? (
          <DomSlot create={() => renderBlock(format, value)} />
        ) : typeof value === "string" ? (
          <Paragraph className="text-small text-ink">{value}</Paragraph>
        ) : (
          <Preformatted>{text(value)}</Preformatted>
        )}
      </Stack>
    </section>
  );
}

function RelationsHost({
  detail,
  response,
  relations,
}: {
  detail: Detail;
  response: Record<string, unknown>;
  relations: ObjectPage["relations"];
}): ReactElement | null {
  const { outgoingField, incomingField } = detail;
  if (!relations || (!outgoingField && !incomingField)) return null;
  const renderFn = relations as (panel: { outgoing: unknown; incoming: unknown }) => HTMLElement;
  return (
    <DomSlot
      create={() =>
        renderFn({
          outgoing: outgoingField ? response[outgoingField] : undefined,
          incoming: incomingField ? response[incomingField] : undefined,
        })
      }
    />
  );
}

interface LoadedObject {
  readonly response: Record<string, unknown>;
  readonly entity: Record<string, unknown>;
}

async function fetchObject(page: ObjectPage, detail: Detail): Promise<LoadedObject> {
  const response = record(await page.invoke(detail.operation, { [detail.inputField]: page.id }, page.signal));
  if (!response) throw new Error("This object is unavailable.");
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  if (!entity) throw new Error("This object is unavailable.");
  return { response, entity };
}

function useLoadedObject(page: ObjectPage, detail: Detail | undefined) {
  const [loaded, setLoaded] = useState<LoadedObject | null>(null);
  const [error, setError] = useState<string | null>(detail ? null : "This collection has no object page.");
  useEffect(() => {
    if (!detail) return;
    let active = true;
    void fetchObject(page, detail)
      .then((res) => {
        if (active) setLoaded(res);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "This object is unavailable.");
      });
    return () => {
      active = false;
    };
  }, [page, detail]);
  return { loaded, error };
}

function ObjectBody({
  page,
  detail,
  loaded,
}: {
  page: ObjectPage;
  detail: Detail;
  loaded: LoadedObject;
}): ReactElement {
  const skip = detail.entityField ? [] : [detail.outgoingField, detail.incomingField];
  const formats = page.metadata.fields ?? {};
  const title = text(detail.titleField ? (loaded.entity[detail.titleField] ?? page.id) : page.id);
  return (
    <Stack gap={3} className="ui-object-page">
      <PageHeader>
        <TextLink href={hashHref("collection", page.operation)} className="text-small text-muted no-underline">
          {page.metadata.label}
        </TextLink>
        <PageTitle>{title}</PageTitle>
      </PageHeader>
      {Object.entries(loaded.entity)
        .filter(([name]) => !skip.includes(name))
        .map(([name, value]) => {
          const format = Object.hasOwn(formats, name) ? formats[name] : undefined;
          return (
            <FieldSection
              key={name}
              name={name}
              value={value}
              {...(format ? { format } : {})}
              renderBlock={page.renderBlock}
            />
          );
        })}
      <RelationsHost detail={detail} response={loaded.response} relations={page.relations} />
    </Stack>
  );
}

export default function ObjectPageView({ page }: { readonly page: ObjectPage }): ReactElement {
  const detail = page.metadata.detail;
  const { loaded, error } = useLoadedObject(page, detail);
  if (error) {
    return (
      <Alert variant="problem">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!detail || !loaded) return <Paragraph className="text-small text-muted">Loading…</Paragraph>;
  return <ObjectBody page={page} detail={detail} loaded={loaded} />;
}
