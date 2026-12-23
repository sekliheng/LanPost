import type { ReactNode } from 'react';
import type { DocumentRecord, RequestRecord } from '../../../shared/records.ts';
import type { Tab } from '../../../shared/tabs.ts';
import { duplicateItem, resolveConflicts, saveCopy } from '../lib/actions.ts';
import { personName, useAccess, useHost } from '../lib/sharing.ts';
import { useReady } from '../stores/data.ts';
import { conflictsOf, isUnsaved } from '../stores/tabs.ts';
import { usePeople } from './People.tsx';
import { Button, Note } from './ui.tsx';

const Line = ({ children, isUrgent = false }: { children: ReactNode; isUrgent?: boolean }) => (
  <div
    {...(isUrgent && { role: 'alert' })}
    className={`flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-1.5 text-xs ${
      isUrgent ? '' : 'text-muted'
    }`}
  >
    {children}
  </div>
);

const Small = (props: React.ComponentProps<typeof Button>) => (
  <Button className="h-6 px-2 text-xs" {...props} />
);

/** Who shares this, whether it can be changed, and what others are doing to it. */
export function SharedStatus({
  tab,
  record,
}: {
  tab: Tab;
  record: RequestRecord | DocumentRecord | undefined;
}) {
  const rootId = record && (record.projectId ?? record.id);
  const host = useHost(rootId);
  const access = useAccess(rootId);
  const ready = useReady((s) => s);
  const editors = usePeople()
    .filter(({ itemId, isEditing }) => isEditing && itemId === record?.id)
    .map(({ name }) => name);
  const isRequest = tab.kind === 'request';

  if (!record) {
    if (tab.recordId === null) return null;
    return (
      <Line isUrgent>
        <Note tone="warning">
          This was deleted, or is no longer shared with you. Your edits are kept here until you
          close the tab.
        </Note>
        <Small onClick={() => saveCopy(tab.id)}>Save a copy…</Small>
      </Line>
    );
  }
  const conflicts = conflictsOf(tab, record);
  return (
    <>
      {conflicts.length > 0 && (
        <Line isUrgent>
          <Note tone="warning">
            {personName(record.updatedBy, ready)} changed what you are changing here. Nothing is
            lost: compare both versions and choose.
          </Note>
          <Small onClick={() => resolveConflicts(tab.id)}>Compare…</Small>
        </Line>
      )}
      {host && (
        <Line>
          <span>
            Shared by {host.name}
            {!host.isOnline &&
              `, who is offline. This is the last copy you received, and it cannot be changed until ${host.name} is back`}
            {host.isOnline && access === 'edit' && '. What you save changes it for everyone'}
            {host.isOnline &&
              access === 'view' &&
              (isRequest
                ? `. You can change and send it here. ${host.name} does not see your changes`
                : '. You can read it, but not change it')}
            .
          </span>
          {!host.isOnline && record.projectId !== null && (
            <Small
              onClick={() => duplicateItem({ type: 'project', id: record.projectId ?? '' })}
              title="Makes a copy of the whole project that is yours"
            >
              Duplicate to my projects
            </Small>
          )}
          {access === 'view' && isUnsaved(tab) && (
            <Small onClick={() => saveCopy(tab.id)}>Save a copy…</Small>
          )}
        </Line>
      )}
      {editors.length > 0 && (
        <Line>
          <span role="status">
            {editors.join(', ')} {editors.length === 1 ? 'is' : 'are'} editing this.
          </span>
        </Line>
      )}
    </>
  );
}
