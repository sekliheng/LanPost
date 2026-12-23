import { useState } from 'react';
import { findInRequest } from '../../../shared/findSecrets.ts';
import { recordNameSchema } from '../../../shared/records.ts';
import { discardTab, listPlaces, saveNewRequest, saveTab } from '../lib/actions.ts';
import { useIsSharedByUs } from '../lib/sharing.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { activeWorkspace, getReady, useReady } from '../stores/data.ts';
import { getTab, tabContent } from '../stores/tabs.ts';
import { closeDialog, useUi, type OpenDialog } from '../stores/ui.ts';
import { CookieDialog } from './CookiesPage.tsx';
import { CommandPalette } from './CommandPalette.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { Button, inputStyle, Modal } from './ui.tsx';

export function Dialogs() {
  const dialog = useUi((s) => s.dialog);
  switch (dialog?.kind) {
    case undefined:
      return null;
    case 'name':
      return <NameDialog {...dialog} />;
    case 'confirm':
      return (
        <Modal title={dialog.title} onClose={closeDialog}>
          <p>{dialog.message}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button onClick={closeDialog}>Cancel</Button>
            <Button
              variant="danger"
              onClick={() => {
                closeDialog();
                dialog.run();
              }}
            >
              {dialog.confirm}
            </Button>
          </div>
        </Modal>
      );
    case 'save-request':
      return <SaveRequestDialog {...dialog} />;
    case 'share':
      return <ShareDialog projectId={dialog.projectId} />;
    case 'close-tab':
      return <CloseTabDialog tabId={dialog.tabId} />;
    case 'cookie':
      return <CookieDialog {...dialog} />;
    case 'palette':
      return <CommandPalette />;
  }
}

type Props<K extends OpenDialog['kind']> = Extract<OpenDialog, { kind: K }>;

/** Checks the name, runs the action, and keeps the dialog open if it fails. */
function useNameForm(initial: string, submit: (name: string) => Promise<void>) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string>();
  const [isBusy, setBusy] = useState(false);
  const onSubmit = async () => {
    const parsed = recordNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    setBusy(true);
    try {
      await submit(parsed.data);
      closeDialog();
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };
  const field = (
    <>
      <label htmlFor="record-name" className="mb-1 block text-muted">
        Name
      </label>
      <input
        id="record-name"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setError(undefined);
        }}
        onFocus={(event) => event.target.select()}
        autoFocus
        autoComplete="off"
        aria-invalid={error !== undefined}
        aria-describedby={error ? 'record-name-error' : undefined}
        className={`${inputStyle} h-8 w-full`}
      />
    </>
  );
  const message = error && (
    <p id="record-name-error" role="alert" className="mt-1.5 text-danger">
      {error}
    </p>
  );
  return { field, message, isBusy, onSubmit };
}

function NameDialog({ title, initial, confirm, submit, warning }: Props<'name'>) {
  const { field, message, isBusy, onSubmit } = useNameForm(initial, submit);
  return (
    <Modal title={title} onClose={closeDialog}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit();
        }}
      >
        {field}
        {message}
        {warning && <p className="mt-3 text-danger">{warning}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={isBusy}>
            {confirm}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

const NEW_PROJECT = 'new';

function suggestName(tabId: string): string {
  const tab = getTab(tabId);
  const { method, url } = tab ? tabContent(tab, undefined) : { method: '', url: '' };
  const path = url
    .replace(/^[a-z]+:\/\//i, '')
    .split(/[?#]/)[0]
    ?.trim();
  return path ? `${method} ${path}`.slice(0, 200) : 'New request';
}

function SaveRequestDialog({ tabId, then }: Props<'save-request'>) {
  const [places] = useState(listPlaces);
  const [placeId, setPlaceId] = useState(
    () => (places.find((p) => p.id === getTab(tabId)?.projectId) ?? places[0])?.id ?? NEW_PROJECT,
  );
  const [projectName, setProjectName] = useState('My project');
  const tab = getTab(tabId);
  const record = useReady((s) => s.requests.get(tab?.recordId ?? ''));
  const isShared = useIsSharedByUs(places.find((p) => p.id === placeId)?.projectId);
  const secrets = isShared && tab ? findInRequest(tabContent(tab, record)) : [];

  const { field, message, isBusy, onSubmit } = useNameForm(
    record?.name ?? suggestName(tabId),
    async (name) => {
      let place = places.find((p) => p.id === placeId);
      if (!place) {
        const parsed = recordNameSchema.safeParse(projectName);
        if (!parsed.success) throw new Error('Enter a name for the new project.');
        const workspaceId = activeWorkspace(getReady()).id;
        const project = await unwrap(api.createProject({ workspaceId, name: parsed.data }));
        place = { id: project.id, projectId: project.id, folderId: null, label: '' };
      }
      await saveNewRequest(tabId, name, { projectId: place.projectId, folderId: place.folderId });
      then?.();
    },
  );

  return (
    <Modal title={record ? 'Save a copy' : 'Save request'} onClose={closeDialog}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit();
        }}
      >
        {field}
        <label htmlFor="save-place" className="mt-3 mb-1 block text-muted">
          Save in
        </label>
        <select
          id="save-place"
          value={placeId}
          onChange={(event) => setPlaceId(event.target.value)}
          className={`${inputStyle} h-8 w-full`}
        >
          {places.map((place) => (
            <option key={place.id} value={place.id}>
              {place.label}
            </option>
          ))}
          <option value={NEW_PROJECT}>New project…</option>
        </select>
        {placeId === NEW_PROJECT && (
          <input
            aria-label="Project name"
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
            className={`${inputStyle} mt-2 h-8 w-full`}
          />
        )}
        {secrets.length > 0 && (
          <p role="alert" className="mt-3 text-danger">
            This project is shared, and these places look like they hold a secret:{' '}
            {secrets.join(', ')}. Everyone with access will see it.
          </p>
        )}
        {message}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={isBusy}>
            {secrets.length > 0 ? 'Save and share' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CloseTabDialog({ tabId }: { tabId: string }) {
  const name = useReady((s) => s.requests.get(getTab(tabId)?.recordId ?? '')?.name);
  return (
    <Modal title="Save your changes?" onClose={closeDialog}>
      <p>
        {name ? `“${name}”` : 'This request'} has changes that are not saved. They will be lost if
        you close the tab without saving.
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <Button
          variant="danger"
          onClick={() => {
            closeDialog();
            discardTab(tabId);
          }}
        >
          Don’t save
        </Button>
        <Button onClick={closeDialog}>Cancel</Button>
        <Button
          variant="primary"
          autoFocus
          onClick={() => {
            closeDialog();
            saveTab(tabId, () => discardTab(tabId));
          }}
        >
          Save
        </Button>
      </div>
    </Modal>
  );
}
