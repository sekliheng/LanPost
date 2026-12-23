import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { findInRequest, hasSecretText } from '../../../shared/findSecrets.ts';
import {
  canSendClose,
  isReasonTooLong,
  MAX_CLOSE_REASON,
} from '../../../shared/realtime/closeCodes.ts';
import { badgeOf, typeOf } from '../../../shared/requests.ts';
import { recordNameSchema } from '../../../shared/records.ts';
import {
  discardTab,
  disconnect,
  listPlaces,
  newRequestLabel,
  saveNewDocument,
  saveNewRequest,
  saveTab,
} from '../lib/actions.ts';
import { hostOf, useIsShared } from '../lib/sharing.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { activeWorkspace, getReady, useReady } from '../stores/data.ts';
import { getTab, tabContent } from '../stores/tabs.ts';
import { closeDialog, useUi, type OpenDialog } from '../stores/ui.ts';
import { ApproveScriptsDialog } from './ApproveScriptsDialog.tsx';
import { CookieDialog } from './CookiesPage.tsx';
import { CodeDialog } from './CodeDialog.tsx';
import { CommandPalette, RequestPicker } from './CommandPalette.tsx';
import { ConflictDialog } from './ConflictDialog.tsx';
import { ExportDialog } from './ExportDialog.tsx';
import { ImportDialog } from './ImportDialog.tsx';
import { MoveDialog } from './MoveDialog.tsx';
import { ShareDialog } from './ShareDialog.tsx';
import { Button, inputStyle, Modal, Note } from './ui.tsx';

export function Dialogs() {
  const dialog = useUi((s) => s.dialog);
  const conflict = useUi((s) => s.conflicts[0]);
  switch (dialog?.kind) {
    case undefined:
      return conflict ? <ConflictDialog key={conflict.id} question={conflict} /> : null;
    case 'name':
      return <NameDialog {...dialog} />;
    case 'confirm':
      return (
        <Modal title={dialog.title} onClose={closeDialog}>
          <p className="wrap-anywhere">{dialog.message}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button autoFocus onClick={closeDialog}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                closeDialog();
                dialog.run();
              }}
            >
              {dialog.isDeletion && <Trash2 size={14} aria-hidden />}
              {dialog.confirm}
            </Button>
          </div>
        </Modal>
      );
    case 'save-request':
      return <SaveRequestDialog {...dialog} />;
    case 'approve-scripts':
      return <ApproveScriptsDialog {...dialog} />;
    case 'move':
      return <MoveDialog {...dialog} />;
    case 'share':
      return <ShareDialog rootId={dialog.rootId} />;
    case 'import':
      return <ImportDialog />;
    case 'export':
      return <ExportDialog {...dialog} />;
    case 'code':
      return <CodeDialog {...dialog} />;
    case 'save-document':
      return <SaveDocumentDialog {...dialog} />;
    case 'pick-request':
      return <RequestPicker {...dialog} />;
    case 'close-tab':
      return <CloseTabDialog tabId={dialog.tabId} />;
    case 'disconnect':
      return <DisconnectDialog tabId={dialog.tabId} />;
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
    <Note id="record-name-error" role="alert" className="mt-1.5">
      {error}
    </Note>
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
        {warning && (
          <Note tone="warning" className="mt-3">
            {warning}
          </Note>
        )}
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
  if (!tab) return 'New request';
  const content = tabContent(tab, undefined);
  const { url } = content;
  const path = url
    .replace(/^[a-z]+:\/\//i, '')
    .split(/[?#]/)[0]
    ?.trim();
  return path ? `${badgeOf(content)} ${path}`.slice(0, 200) : newRequestLabel(typeOf(content));
}

function SaveRequestDialog({ tabId, then }: Props<'save-request'>) {
  const [places] = useState(listPlaces);
  const [placeId, setPlaceId] = useState(
    () => (places.find((p) => p.id === getTab(tabId)?.projectId) ?? places[0])?.id ?? NEW_PROJECT,
  );
  const [projectName, setProjectName] = useState('My project');
  const tab = getTab(tabId);
  const record = useReady((s) => s.requests.get(tab?.recordId ?? ''));
  const isShared = useIsShared(places.find((p) => p.id === placeId)?.projectId);
  const secrets = isShared && tab ? findInRequest(tabContent(tab, record)) : [];

  const { field, message, isBusy, onSubmit } = useNameForm(
    record?.name ?? suggestName(tabId),
    async (name) => {
      const place = places.find((p) => p.id === placeId);
      const projectId = place?.projectId ?? (await makeProject(projectName));
      await saveNewRequest(tabId, name, { projectId, folderId: place?.folderId ?? null });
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
        <PlaceField places={places} {...{ placeId, setPlaceId, projectName, setProjectName }} />
        {secrets.length > 0 && (
          <Note tone="warning" role="alert" className="mt-3">
            This project is shared, and these places look like they hold a secret:{' '}
            {secrets.join(', ')}. Everyone with access will see it.
          </Note>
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

function SaveDocumentDialog({ documentId, tabId, then }: Props<'save-document'>) {
  const [places] = useState(() => listPlaces().filter(({ folderId }) => folderId === null));
  const [placeId, setPlaceId] = useState(
    () => places.find(({ projectId }) => hostOf(projectId) === null)?.id ?? NEW_PROJECT,
  );
  const [projectName, setProjectName] = useState('My project');
  const record = useReady((s) => s.documents.get(documentId ?? ''));
  const text = getTab(tabId ?? '')?.text ?? record?.content ?? '';
  const isShared = useIsShared(placeId);
  const isWarned = isShared && hasSecretText(text);
  const { field, message, isBusy, onSubmit } = useNameForm(
    record?.name ?? 'My document',
    async (name) => {
      const projectId = placeId === NEW_PROJECT ? await makeProject(projectName) : placeId;
      await saveNewDocument({ documentId, tabId }, name, projectId);
      then?.();
    },
  );
  return (
    <Modal title="Save a copy" onClose={closeDialog}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit();
        }}
      >
        {field}
        <PlaceField places={places} {...{ placeId, setPlaceId, projectName, setProjectName }} />
        {isWarned && (
          <Note tone="warning" role="alert" className="mt-3">
            This project is shared, and the text looks like it holds a secret. Everyone with access
            will see it.
          </Note>
        )}
        {message}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={isBusy}>
            {isWarned ? 'Save and share' : 'Save'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

async function makeProject(name: string): Promise<string> {
  const parsed = recordNameSchema.safeParse(name);
  if (!parsed.success) throw new Error('Enter a name for the new project.');
  const workspaceId = activeWorkspace(getReady()).id;
  return (await unwrap(api.createProject({ workspaceId, name: parsed.data }))).id;
}

function PlaceField({
  places,
  placeId,
  setPlaceId,
  projectName,
  setProjectName,
}: {
  places: readonly { id: string; label: string }[];
  placeId: string;
  setPlaceId: (id: string) => void;
  projectName: string;
  setProjectName: (name: string) => void;
}) {
  return (
    <>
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
    </>
  );
}

function DisconnectDialog({ tabId }: { tabId: string }) {
  const [code, setCode] = useState('1000');
  const [reason, setReason] = useState('');
  const isCodeWrong = !canSendClose(code.trim() === '' ? NaN : Number(code));
  const isTooLong = isReasonTooLong(reason);
  return (
    <Modal title="Disconnect" onClose={closeDialog}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (isCodeWrong || isTooLong) return;
          closeDialog();
          disconnect(tabId, { code: Number(code), reason });
        }}
      >
        <label className="mb-1 block text-muted" htmlFor="close-code">
          Close code
        </label>
        <input
          id="close-code"
          inputMode="numeric"
          autoFocus
          value={code}
          aria-invalid={isCodeWrong}
          aria-describedby="close-code-help"
          onChange={(event) => setCode(event.target.value)}
          className={`${inputStyle} h-8 w-28`}
        />
        <div id="close-code-help" className="mt-1 text-xs text-muted">
          {isCodeWrong && <Note>This code cannot be sent.</Note>}
          <p>1000 is a normal end. Apps can use 3000 to 4999 for their own meaning.</p>
        </div>
        <label className="mt-3 mb-1 block text-muted" htmlFor="close-reason">
          Reason (optional)
        </label>
        <input
          id="close-reason"
          value={reason}
          aria-invalid={isTooLong}
          onChange={(event) => setReason(event.target.value)}
          className={`${inputStyle} h-8 w-full`}
        />
        {isTooLong && (
          <Note role="alert" className="mt-1 text-xs">
            The reason can hold up to {MAX_CLOSE_REASON} bytes.
          </Note>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={isCodeWrong || isTooLong}>
            Disconnect
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function CloseTabDialog({ tabId }: { tabId: string }) {
  const { recordId, kind } = getTab(tabId) ?? {};
  const name = useReady(
    (s) => (s.requests.get(recordId ?? '') ?? s.documents.get(recordId ?? ''))?.name,
  );
  return (
    <Modal title="Save your changes?" onClose={closeDialog}>
      <p>
        {name ? `“${name}”` : `This ${kind}`} has changes that are not saved. They will be lost if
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
          <Trash2 size={14} aria-hidden /> Don’t save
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
