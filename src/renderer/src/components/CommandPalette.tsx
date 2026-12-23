import { Command as Palette } from 'cmdk';
import { FileText } from 'lucide-react';
import { useState } from 'react';
import type { Command } from '../../../shared/ipc.ts';
import type { RequestRecord } from '../../../shared/records.ts';
import { badgeOf } from '../../../shared/requests.ts';
import { requestTypes } from '../../../shared/realtime/request.ts';
import {
  newRequestLabel,
  openNew,
  openRecord,
  runCommand,
  shortcutText,
  switchWorkspace,
} from '../lib/actions.ts';
import { activeWorkspace, inOrder, useReady } from '../stores/data.ts';
import { closeDialog, type OpenDialog } from '../stores/ui.ts';
import { methodColor } from './ui.tsx';

const MAX_REQUESTS = 50;
const liveTypes = requestTypes.filter((type) => type !== 'http');

const commands: [Command, string][] = [
  ['new-tab', 'New request'],
  ['new-project', 'New project'],
  ['new-workspace', 'New workspace'],
  ['import', 'Import a file or cURL command'],
  ['send', 'Send request'],
  ['save', 'Save'],
  ['close-tab', 'Close tab'],
  ['toggle-console', 'Show or hide console'],
  ['toggle-layout', 'Move response beside or below'],
  ['open-cookies', 'Open cookies'],
  ['open-network', 'Open network'],
  ['open-settings', 'Open settings'],
];

const itemStyle =
  'flex h-8 items-center gap-2 rounded px-2 data-[selected=true]:bg-hover cursor-default';
const groupStyle =
  '**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:text-muted';

export function CommandPalette() {
  const ready = useReady((s) => s);
  const current = activeWorkspace(ready);
  const projects = new Map(
    [...ready.projects].filter(([, project]) => project.workspaceId === current.id),
  );
  const [search, setSearch] = useState('');
  // Thousands of items would make typing slow, so requests are narrowed down first.
  const words = search.toLowerCase().split(/\s+/);
  const requests = [...ready.requests.values()]
    .filter((request) => {
      const { projectId, name, url } = request;
      const text = `${badgeOf(request)} ${name} ${url}`.toLowerCase();
      return projects.has(projectId) && words.every((word) => text.includes(word));
    })
    .slice(0, MAX_REQUESTS);
  const documents = [...ready.documents.values()]
    .filter(({ projectId, workspaceId, name }) => {
      const isHere = projectId === null ? workspaceId === current.id : projects.has(projectId);
      return isHere && words.every((word) => name.toLowerCase().includes(word));
    })
    .slice(0, MAX_REQUESTS);

  const choose = (run: () => void) => () => {
    closeDialog();
    // The palette counts as an open dialog until it has closed.
    setTimeout(run);
  };

  return (
    <Palette.Dialog
      open
      onOpenChange={(open) => !open && closeDialog()}
      label="Command palette"
      overlayClassName="fixed inset-0 z-40 bg-black/40"
      contentClassName="fixed top-[15%] left-1/2 z-50 w-140 -translate-x-1/2 overflow-hidden rounded-lg border border-line bg-raised shadow-xl"
    >
      <Palette.Input
        value={search}
        onValueChange={setSearch}
        placeholder="Search requests, documents and commands"
        className="h-11 w-full border-b border-line bg-transparent px-4 text-sm outline-none"
      />
      <Palette.List className="max-h-96 overflow-y-auto p-1.5">
        <Palette.Empty className="p-4 text-center text-muted">Nothing found.</Palette.Empty>
        <Palette.Group heading="Commands" className={groupStyle}>
          {commands.map(([command, label]) => (
            <Palette.Item
              key={command}
              value={label}
              onSelect={choose(() => runCommand(command))}
              className={itemStyle}
            >
              <span className="flex-1">{label}</span>
              <kbd className="font-sans text-xs text-muted">{shortcutText(command)}</kbd>
            </Palette.Item>
          ))}
          {liveTypes.map((type) => (
            <Palette.Item
              key={type}
              value={newRequestLabel(type)}
              onSelect={choose(() => openNew(type))}
              className={itemStyle}
            >
              {newRequestLabel(type)}
            </Palette.Item>
          ))}
        </Palette.Group>
        {requests.length > 0 && (
          <Palette.Group heading="Requests" className={groupStyle}>
            {requests.map((request) => (
              <RequestItem
                key={request.id}
                request={request}
                note={projects.get(request.projectId)?.name}
                onSelect={choose(() => openRecord({ type: 'request', id: request.id }))}
              />
            ))}
          </Palette.Group>
        )}
        {documents.length > 0 && (
          <Palette.Group heading="Documents" className={groupStyle}>
            {documents.map(({ id, name, projectId }) => (
              <Palette.Item
                key={id}
                value={id}
                keywords={[name]}
                onSelect={choose(() => openRecord({ type: 'document', id }))}
                className={itemStyle}
              >
                <FileText size={14} aria-hidden className="shrink-0 text-muted" />
                <span className="truncate">{name}</span>
                <span className="min-w-0 flex-1 truncate text-right text-xs text-muted">
                  {projects.get(projectId ?? '')?.name}
                </span>
              </Palette.Item>
            ))}
          </Palette.Group>
        )}
        {ready.workspaces.size > 1 && (
          <Palette.Group heading="Workspaces" className={groupStyle}>
            {inOrder(ready.workspaces.values()).map(({ id, name }) => (
              <Palette.Item
                key={id}
                value={id}
                keywords={[name]}
                onSelect={choose(() => switchWorkspace(id))}
                className={itemStyle}
              >
                Switch to {name}
              </Palette.Item>
            ))}
          </Palette.Group>
        )}
      </Palette.List>
    </Palette.Dialog>
  );
}

function RequestItem({
  request,
  note,
  onSelect,
}: {
  request: RequestRecord;
  note: string | undefined;
  onSelect: () => void;
}) {
  const { id, name, url } = request;
  const method = badgeOf(request);
  return (
    <Palette.Item
      value={id}
      keywords={[name, method, url]}
      onSelect={onSelect}
      className={itemStyle}
    >
      <span className={`w-14 shrink-0 truncate text-xs font-semibold ${methodColor(method)}`}>
        {method}
      </span>
      <span className="truncate">{name}</span>
      <span className="min-w-0 flex-1 truncate text-right text-xs text-muted">{note}</span>
    </Palette.Item>
  );
}

/** Chooses a request of one project, to link to it. */
export function RequestPicker({
  projectId,
  choose,
}: Extract<OpenDialog, { kind: 'pick-request' }>) {
  const all = useReady((s) => s.requests);
  const [search, setSearch] = useState('');
  const words = search.toLowerCase().split(/\s+/);
  const requests = [...all.values()]
    .filter((request) => {
      const { projectId: id, name, url } = request;
      const text = `${badgeOf(request)} ${name} ${url}`.toLowerCase();
      return id === projectId && words.every((word) => text.includes(word));
    })
    .slice(0, MAX_REQUESTS);
  return (
    <Palette.Dialog
      open
      shouldFilter={false}
      onOpenChange={(open) => !open && closeDialog()}
      label="Link to request"
      overlayClassName="fixed inset-0 z-40 bg-black/40"
      contentClassName="fixed top-[15%] left-1/2 z-50 w-140 -translate-x-1/2 overflow-hidden rounded-lg border border-line bg-raised shadow-xl"
    >
      <Palette.Input
        value={search}
        onValueChange={setSearch}
        placeholder="Search requests in this project"
        className="h-11 w-full border-b border-line bg-transparent px-4 text-sm outline-none"
      />
      <Palette.List className="max-h-96 overflow-y-auto p-1.5">
        <Palette.Empty className="p-4 text-center text-muted">No requests found.</Palette.Empty>
        {requests.map((request) => (
          <RequestItem
            key={request.id}
            request={request}
            note={request.url}
            onSelect={() => {
              closeDialog();
              // After the dialog has given the focus back.
              setTimeout(() => choose(request));
            }}
          />
        ))}
      </Palette.List>
    </Palette.Dialog>
  );
}
