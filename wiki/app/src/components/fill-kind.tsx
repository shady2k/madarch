/**
 * The kind page's way into the fill (the design change of madarch-64o5.71): one press opens the preparation panel with
 * this kind and its prerequisites preselected. It never starts an agent by itself.
 */
import type { ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/button.js';
import { usePageAction, useRegisterFillKind } from './ui/page-actions.js';
import { valueAt } from '../../../../src/page-contract/index.js';
import { prepareAddress } from '../address.js';
import type { SectionContext } from './types.js';

export function FillKindSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t } = useTranslation();
  const path = typeof context.section.params['kindPath'] === 'string' ? context.section.params['kindPath'] : 'name';
  const kind = valueAt(context.data, path);
  const name = typeof kind === 'string' && kind !== '' ? kind : null;
  const nav = name === null ? undefined : context.navigation?.kinds.find((one) => one.kind === name);
  const isAuthored = nav?.authored === true;
  const actionTarget = usePageAction(true, 'fill-kind', 20);
  useRegisterFillKind(name);
  const button = (
    <Button
      variant={isAuthored ? 'outline' : 'default'}
      size="default"
      fit
      disabled={name === null}
      disabledReason={t('prepare.noKinds')}
      aria-label={nav === undefined ? undefined : t('fillKind.ariaLabel', { kind: nav.many })}
      onClick={() => { if (name !== null) context.open(prepareAddress([name])); }}
      data-testid="fill-kind"
    >
      {t('fillKind.button')}
    </Button>
  );
  return actionTarget === null ? button : createPortal(button, actionTarget);
}
