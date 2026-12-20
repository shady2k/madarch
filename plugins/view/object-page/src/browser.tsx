import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  route,
  text,
  type UiComponentContext,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { Alert, AlertDescription, PageHeader, PageTitle, Paragraph, Stack, TextLink } from "@madarch/ui-primitives";
import { FieldSection, RelationsHost, type CollectionPresentation, type Detail } from "./sections.tsx";

interface ResolvedObject {
  readonly operation: string;
  readonly id: string;
  readonly metadata: CollectionPresentation;
}

interface LoadedObject {
  readonly response: Record<string, unknown>;
  readonly entity: Record<string, unknown>;
}

const strProp = (props: UiComponentContext["props"], key: string, fallback?: string): string | undefined =>
  typeof props?.[key] === "string" ? props[key] : fallback;

function resolveObject(context: UiComponentContext): ResolvedObject | undefined {
  const parts = context.route ?? route();
  const opName = strProp(context.props, "operation", parts[1]);
  const id = strProp(context.props, "id", parts[2]);
  if (!opName || !id) return undefined;
  const descriptor = context.operations.find((candidate) => candidate.name === opName);
  return descriptor?.collection ? { operation: descriptor.name, id, metadata: descriptor.collection } : undefined;
}

async function fetchObject(context: UiComponentContext, target: ResolvedObject, detail: Detail): Promise<LoadedObject> {
  const response = record(await context.invoke(detail.operation, { [detail.inputField]: target.id }, context.signal));
  if (!response) throw new Error("This object is unavailable.");
  const entity = detail.entityField ? record(response[detail.entityField]) : response;
  if (!entity) throw new Error("This object is unavailable.");
  return { response, entity };
}

function useLoadedObject(context: UiComponentContext, target: ResolvedObject | undefined) {
  const detail = target?.metadata.detail;
  const [loaded, setLoaded] = useState<LoadedObject | null>(null);
  const [error, setError] = useState<string | null>(
    !target ? "This object is unavailable." : detail ? null : "This collection has no object page.",
  );
  useEffect(() => {
    if (!target || !detail) return;
    let active = true;
    void fetchObject(context, target, detail)
      .then((res) => {
        if (active) setLoaded(res);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : "This object is unavailable.");
      });
    return () => {
      active = false;
    };
  }, [context, target, detail]);
  return { detail, loaded, error };
}

function ObjectBody({
  context,
  target,
  detail,
  loaded,
}: {
  context: UiComponentContext;
  target: ResolvedObject;
  detail: Detail;
  loaded: LoadedObject;
}): ReactElement {
  const skip = detail.entityField ? [] : [detail.outgoingField, detail.incomingField];
  const formats = target.metadata.fields ?? {};
  const title = text(detail.titleField ? (loaded.entity[detail.titleField] ?? target.id) : target.id);
  return (
    <Stack gap={3} className="ui-object-page">
      <PageHeader>
        <TextLink href={hashHref("collection", target.operation)} className="text-small text-muted no-underline">
          {target.metadata.label}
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
              renderBlock={context.renderBlock}
            />
          );
        })}
      <RelationsHost detail={detail} response={loaded.response} context={context} />
    </Stack>
  );
}

export default function ObjectPageView({ context }: UiReactComponentProps): ReactElement {
  const target = useMemo(() => resolveObject(context), [context]);
  const { detail, loaded, error } = useLoadedObject(context, target);
  if (error) {
    return (
      <Alert variant="problem">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    );
  }
  if (!target || !detail || !loaded) return <Paragraph className="text-small text-muted">Loading…</Paragraph>;
  return <ObjectBody context={context} target={target} detail={detail} loaded={loaded} />;
}
