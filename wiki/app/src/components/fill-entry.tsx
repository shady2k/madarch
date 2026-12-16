
/** The top bar's «Заполнить…» press: it opens the catalogue's explicit selection mode. */
import type { ReactElement } from 'react';
import { PlayIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ShellCompactAction } from './ui/shell.js';
import { OfflineAction } from './ui/offline-action.js';
import { useConnection } from '../connection.js';
import { catalogueSelectionAddress } from '../address.js';

export function FillEntry({ open }: { readonly open: (path: string) => void }): ReactElement {
  const { t } = useTranslation();
  const connection = useConnection();
  return (
    <OfflineAction offline={connection.offline}>
      <ShellCompactAction showIcon icon={PlayIcon} label={t('knowledge.fillRun.open')} data-testid="fill-entry"
        disabled={connection.offline} disabledReason={t('connection.actionsDisabled')} onClick={() => open(catalogueSelectionAddress())} />
    </OfflineAction>
  );
}
