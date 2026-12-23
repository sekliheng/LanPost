import { isEverything } from '../../../shared/realtime/topics.ts';
import { findInRequest, findInResponse, hasSecretText } from '../../../shared/findSecrets.ts';
import type { Edit } from '../../../shared/edits.ts';
import { fieldLabel, settle } from '../../../shared/merge.ts';
import type { DocumentRecord, HeaderList, RequestRecord } from '../../../shared/records.ts';
import type { Command } from '../../../shared/ipc.ts';
import type { RecordRef } from '../../../shared/records.ts';
import {
  changedFields,
  contentOf,
  emptyRequest,
  type RequestContent,
  typeOf,
  type RequestData,
} from '../../../shared/requests.ts';
import type { ScriptToApprove } from '../../../shared/scripts.ts';
import type { Tab as SavedTab, TabKind } from '../../../shared/tabs.ts';
import { readCurl } from '../../../shared/transfer/curl.ts';
import { Report, type ReportEntry } from '../../../shared/transfer/report.ts';
import type { Secrets } from '../../../shared/transfer/tree.ts';
import type { Settings } from '../../../shared/settings.ts';
import {
  describeMessage,
  emptyOutgoing,
  outgoingSchema,
  type Listener,
  type Outgoing,
  typeLabels,
  type RequestType,
  type SavedMessage,
} from '../../../shared/realtime/request.ts';
import {
  compose,
  composed,
  isOpen,
  openConnections,
  useConnections,
} from '../stores/connections.ts';
import { logSend } from '../stores/console.ts';
import { activeWorkspace, getReady, inOrder, useData, type Ready } from '../stores/data.ts';
import {
  activateTab,
  getTab,
  isUnsaved,
  newTab,
  openTab,
  removeTabs,
  savedTabs,
  setResponse,
  conflictsOf,
  replaceTab,
  tabContent,
  updateTab,
  useTabs,
  withEdit,
  withLatest,
  withText,
} from '../stores/tabs.ts';
import { askConflict, closeDialog, notify, openDialog, useUi } from '../stores/ui.ts';
import { api, isConflict, messageOf, unwrap } from './api.ts';
import { describePart } from './comparison.ts';
import { projectOfTab } from './variables.ts';
import {
  canEdit,
  confirmSecrets,
  isShared,
  nameOfRoot,
  newPlaces,
  personName,
  placesInside,
  rootOfItem,
  rootOfOpenItem,
} from './sharing.ts';
import { forgetTab } from './useTabMemory.ts';

/** Runs something the user asked for, and shows a message if it fails. */
export function attempt(work: () => Promise<unknown>): void {
  work().catch((error: unknown) => notify({ tone: 'error', message: messageOf(error) }));
}

/** The same for saving in the background. Never rejects. */
export const reportFailure = (work: Promise<unknown>): Promise<void> =>
  work.then(
    () => undefined,
    (error: unknown) => notify({ tone: 'error', message: messageOf(error) }),
  );

export const updateSettings = (changes: Partial<Settings>) =>
  attempt(() => unwrap(api.updateSettings(changes)));

const askName = (
  title: string,
  confirm: string,
  initial: string,
  submit: (name: string) => Promise<void>,
  warning?: string,
) => openDialog({ kind: 'name', title, confirm, initial, submit, ...(warning && { warning }) });

// Changes to what is in a project

/** Any change inside a project or document. What others share is changed on their computer. */
export const edit = (change: Edit) => unwrap(api.edit(change));

/** Makes something new, and returns what it is. */
async function make(change: Edit): Promise<RecordRef> {
  const [made] = await edit(change);
  if (!made) throw new Error('Nothing was made. Try again.');
  return made;
}

const recordFor = ({ type, id }: RecordRef, ready = getReady()) => ready[`${type}s`].get(id);
export const revisionOf = (item: RecordRef): number => recordFor(item)?.revision ?? 1;

const NEWER_MS = 5_000;

/** After a conflict, waits until the change that came first is known here as well. */
function waitForNewer(item: RecordRef, revision: number): Promise<void> {
  const isHere = () => (recordFor(item)?.revision ?? Infinity) > revision;
  if (isHere()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, NEWER_MS);
    const stop = useData.subscribe(() => isHere() && finish());
  });
}

export interface FieldEdit {
  item: RecordRef;
  /** The revision that was shown when the user started. */
  base: number;
  name: string;
  label: string;
  mine: string;
  /** What the field holds now. */
  theirs: () => string;
  save: (base: number) => Promise<unknown>;
  saveCopy?: () => void;
}

/** Changes one field. If someone else has changed it first, the user chooses. */
export async function editField(field: FieldEdit): Promise<void> {
  const { item, base, name, label, mine, save, saveCopy } = field;
  try {
    await save(base);
    return;
  } catch (error) {
    if (!isConflict(error)) {
      if (!isShared(rootOfItem(item))) throw error;
      // The field goes back to what is saved, so what was typed is repeated here.
      throw new Error(
        `${messageOf(error)} Not saved, ${label.toLowerCase()} of “${name}”: ${mine}`,
        { cause: error },
      );
    }
  }
  await waitForNewer(item, base);
  const now = recordFor(item);
  if (!now) throw new Error(`“${name}” was deleted, so your change was not saved: ${mine}`);
  const { revision, updatedBy } = now;
  askConflict({
    id: `${item.id}:${label}`,
    name,
    who: personName(updatedBy),
    parts: [{ id: 'field', label, mine, theirs: field.theirs() }],
    resolve: (choices) => {
      if (choices.field === 'mine') attempt(() => editField({ ...field, base: revision }));
    },
    ...(saveCopy && { saveCopy }),
  });
}

// Workspaces

const showWorkspace = (id: string) => updateSettings({ activeWorkspaceId: id });

/** Tabs close with their workspace, and connections with their tabs. So this asks first. */
function onceDisconnected(run: () => void): void {
  const { length } = openConnections();
  if (length === 0) return run();
  openDialog({
    kind: 'confirm',
    title: length === 1 ? 'Close the open connection?' : `Close ${length} open connections?`,
    message: 'Connections only stay open in the workspace you are in. Their messages are not kept.',
    confirm: 'Disconnect and continue',
    run,
  });
}

export const switchWorkspace = (id: string) =>
  id === activeWorkspace(getReady()).id
    ? showWorkspace(id)
    : onceDisconnected(() => showWorkspace(id));

export const createWorkspace = () =>
  onceDisconnected(() =>
    askName('New workspace', 'Create', '', async (name) => {
      const { id } = await unwrap(api.createWorkspace({ name }));
      showWorkspace(id);
    }),
  );

export function renameWorkspace(): void {
  const { id, name } = activeWorkspace(getReady());
  askName('Rename workspace', 'Rename', name, async (next) => {
    await unwrap(api.renameWorkspace({ id, name: next }));
  });
}

export function deleteWorkspace(): void {
  const { id, name } = activeWorkspace(getReady());
  const remove = async () => {
    await unwrap(api.deleteWorkspace({ id }));
    notify({
      tone: 'info',
      message: `Deleted “${name}”`,
      action: {
        label: 'Undo',
        run: () =>
          attempt(async () => {
            await unwrap(api.restoreWorkspace({ id }));
            switchWorkspace(id);
          }),
      },
    });
  };
  onceDisconnected(() => attempt(remove));
}

// Projects, folders, requests and examples

export const createProject = () =>
  askName('New project', 'Create', '', async (name) => {
    const workspaceId = activeWorkspace(getReady()).id;
    await unwrap(api.createProject({ workspaceId, name }));
    useUi.setState({ sidebarView: 'projects' });
  });

const placeIn = (parent: RecordRef) => {
  const folder = getReady().folders.get(parent.id);
  return folder
    ? { projectId: folder.projectId, folderId: folder.id }
    : { projectId: parent.id, folderId: null };
};

export const createFolder = (parent: RecordRef) =>
  askName('New folder', 'Create', '', async (name) => {
    const { projectId, folderId } = placeIn(parent);
    const { id } = await make({ kind: 'createFolder', projectId, parentId: folderId, name });
    useUi.setState({ revealed: id });
  });

export const newRequestLabel = (type: RequestType) =>
  type === 'http' ? 'New request' : `New ${typeLabels[type]} request`;

export const createRequest = (parent: RecordRef, type: RequestType) =>
  attempt(async () => {
    const content = emptyRequest(type);
    const name = newRequestLabel(type);
    const made = await make({ kind: 'createRequest', ...placeIn(parent), name, content });
    useUi.setState({ revealed: made.id });
    openRecord(made);
  });

export const createDocument = (projectId: string) =>
  askName('New document', 'Create', '', async (name) => {
    const made = await make({ kind: 'createDocument', projectId, name, content: '' });
    useUi.setState({ revealed: made.id });
    openRecord(made);
  });

export function renameItem(item: RecordRef, name: string): void {
  const base = revisionOf(item);
  askName(`Rename ${item.type}`, 'Rename', name, (next) =>
    editField({
      ...{ item, base, name, label: 'Name', mine: next },
      theirs: () => {
        const record = recordFor(item);
        return record && 'name' in record ? record.name : '';
      },
      save: (revision) => edit({ kind: 'rename', item, base: revision, name: next }),
    }),
  );
}

export const duplicateItem = (item: RecordRef) =>
  attempt(async () => {
    const copy = await make({ kind: 'duplicate', item });
    useUi.setState({ revealed: copy.id });
    openRecord(copy);
    if (item.type === 'project') {
      notify({ tone: 'info', message: `Made “${nameOfRoot(copy.id)}” in your projects.` });
    }
  });

/** Puts a document in one of our own projects, where nobody else changes it. */
export const copyDocument = (documentId: string) =>
  openDialog({ kind: 'save-document', documentId, tabId: null });

/** Deletions that this user has started, whose tabs are closed here and not by `closeLostTabs`. */
let deleting = 0;

export const deleteItem = (item: RecordRef, name: string) =>
  attempt(async () => {
    const projectId = item.type === 'project' ? null : (rootOfItem(item) ?? null);
    deleting += 1;
    try {
      const deleted = await edit({ kind: 'delete', item });
      const ids = new Set(deleted.map((ref) => ref.id));
      // Tabs with unsaved edits stay open, so nothing typed is lost.
      const closing = useTabs
        .getState()
        .tabs.filter((tab) => tab.recordId !== null && ids.has(tab.recordId) && !isUnsaved(tab));
      removeTabs(closing.map((tab) => tab.id));
      notify({
        tone: 'info',
        message: `Deleted “${name}”`,
        action: {
          label: 'Undo',
          run: () =>
            attempt(async () => {
              await edit({ kind: 'restore', projectId, items: deleted });
              useTabs.setState(({ tabs }) => ({
                tabs: [...tabs, ...closing.filter((c) => !tabs.some((t) => t.id === c.id))],
              }));
            }),
        },
      });
    } finally {
      deleting -= 1;
    }
  });

export function moveItem(item: RecordRef, parent: RecordRef | null, beforeId: string | null): void {
  const move = () => attempt(() => edit({ kind: 'move', item, parent, beforeId }));
  const target = parent ? rootOfItem(parent) : undefined;
  if (target === rootOfItem(item)) move();
  else confirmSecrets([target], placesInside(item), move);
}

// Sharing

export const openShare = (rootId: string) => openDialog({ kind: 'share', rootId });

export const openActivity = (rootId: string) => openPage('activity', rootId);

export const copyText = (text: string) =>
  attempt(async () => {
    await unwrap(api.copyText({ text }));
    notify({ tone: 'info', message: 'Copied' });
  });

export function leaveRoot(rootId: string): void {
  openDialog({
    kind: 'confirm',
    title: `Leave “${nameOfRoot(rootId)}”?`,
    message:
      'It is removed from this computer. Its owner has to share it again to bring it back. Edits you have not saved stay open.',
    confirm: getReady().projects.has(rootId) ? 'Leave project' : 'Leave document',
    isDeletion: true,
    run: () => attempt(() => unwrap(api.leaveRoot({ rootId }))),
  });
}

let toldViewing = 'null';

/** Tells people who can see the same project which of its items is open here. */
function tellViewing(): void {
  const { tabs, activeTabId } = useTabs.getState();
  const tab = tabs.find(({ id }) => id === activeTabId);
  const rootId = tab && tab.kind !== 'activity' ? rootOfOpenItem(tab) : undefined;
  const isSeen = tab?.recordId && (isShared(rootId) || isShared(tab.recordId));
  const item =
    rootId && isSeen && tab.recordId
      ? { rootId, id: tab.recordId, isEditing: isUnsaved(tab) }
      : null;
  const text = JSON.stringify(item);
  if (text === toldViewing) return;
  toldViewing = text;
  attempt(() => unwrap(api.setViewing({ item })));
}

/** Closes tabs of items that someone else has removed, unless they hold unsaved edits. */
function closeLostTabs(before: Ready, now: Ready): void {
  // When a workspace goes, its tabs are kept in case that is undone.
  if (deleting > 0 || !now.workspaces.has(useTabs.getState().workspaceId ?? '')) return;
  const lost = useTabs
    .getState()
    .tabs.filter(
      (tab) =>
        !isUnsaved(tab) &&
        rootOfOpenItem(tab, before) !== undefined &&
        rootOfOpenItem(tab, now) === undefined,
    );
  const cut = lost.filter(({ id }) => isOpen(id)).map((tab) => recordOf(tab, before)?.name);
  for (const { id } of lost) discardTab(id);
  if (cut.length > 0) {
    const names = cut.map((name) => `“${name}”`).join(', ');
    notify({ tone: 'info', message: `Disconnected ${names}, because it is no longer here.` });
  }
}

/** Tabs that are being saved. Their edits are brought up to date once that is done. */
const saving = new Set<string>();

/** Brings unsaved edits in line with what others have saved. */
function followRecords(before: Ready, now: Ready): void {
  if (before.requests === now.requests && before.documents === now.documents) return;
  for (const tab of useTabs.getState().tabs) {
    const record = recordOf(tab, now);
    if (!record || saving.has(tab.id) || record === recordOf(tab, before)) continue;
    const next = withLatest(tab, record);
    if (next !== tab) replaceTab(next);
  }
}

/** Documents can come from other people, so the whole address is shown before it opens. */
export const openLinkFromDocument = (url: string) =>
  openDialog({
    kind: 'confirm',
    title: 'Open this link in your browser?',
    message: url,
    confirm: 'Open link',
    run: () => attempt(() => unwrap(api.openLink({ url }))),
  });

// Environments

export const createEnvironment = (projectId: string) =>
  askName('New environment', 'Create', '', async (name) => {
    const { id } = await make({ kind: 'createEnvironment', projectId, name });
    chooseEnvironment(projectId, id);
    openPage('environment', id);
  });

export function chooseEnvironment(projectId: string, environmentId: string | null): void {
  const rest = Object.entries(getReady().settings.activeEnvironments).filter(
    ([id]) => id !== projectId,
  );
  if (environmentId !== null) rest.push([projectId, environmentId]);
  updateSettings({ activeEnvironments: Object.fromEntries(rest) });
}

// Tabs

/** Shows what choosing an item opens. The settings of projects and folders have a menu entry. */
export function openRecord({ type, id }: RecordRef): void {
  const canOpen = type === 'request' || type === 'example' || type === 'document';
  if (canOpen || type === 'environment') {
    openTab(newTab({ kind: type, recordId: id }));
  }
}

export const openPage = (kind: Exclude<TabKind, 'request' | 'example'>, recordId?: string) =>
  openTab(newTab({ kind, recordId: recordId ?? null }));

export const openSettings = () => openPage('settings');

/** The project in view, whose variables a new request starts with. */
function currentProject(): string | null {
  const { tabs, activeTabId } = useTabs.getState();
  const active = tabs.find((tab) => tab.id === activeTabId);
  const inView = active && projectOfTab(active);
  if (inView) return inView;
  const ready = getReady();
  const { id } = activeWorkspace(ready);
  const projects = [...ready.projects.values()].filter((p) => p.workspaceId === id);
  return projects.length === 1 ? (projects[0]?.id ?? null) : null;
}

export const openUnsaved = (content: RequestData | RequestContent, projectId = currentProject()) =>
  openTab(newTab({ draft: { ...emptyRequest(), ...content }, projectId }));
export const openNew = (type: RequestType) => openUnsaved(emptyRequest(type));

/** Opens the runner for a project or folder. */
export const openRunner = (id: string) => openPage('runner', id);

/** Reads a cURL command. Its password or token goes straight to encrypted storage. */
async function requestFromCurl(text: string) {
  const secrets: Secrets = new Map();
  const report = new Report();
  const request = readCurl(text, secrets, report);
  for (const [secretId, value] of secrets) await unwrap(api.setSecret({ secretId, value }));
  return { request, report: report.entries() };
}

/** Opens a cURL command as a new request, and returns what was left out. */
export async function importCurl(text: string): Promise<ReportEntry[]> {
  const { request, report } = await requestFromCurl(text);
  openUnsaved(request);
  return report;
}

/** Fills an empty tab. A request that is already there is not replaced. */
export const pasteCurl = (tabId: string, text: string) =>
  attempt(async () => {
    const { request, report } = await requestFromCurl(text);
    const tab = getTab(tabId);
    const isEmpty = tab?.recordId === null && tabContent(tab, undefined).url.trim() === '';
    if (isEmpty) editRequest(tabId, request);
    else openUnsaved(request);
    const notes = report.map(({ message, places }) =>
      places.length > 0 ? `${message} (${places.join(', ')})` : message,
    );
    if (!isEmpty) notes.unshift('The cURL command is in a new tab.');
    if (report.length > 0) notify({ tone: 'info', message: `Imported. ${notes.join(' ')}` });
    else if (!isEmpty) notify({ tone: 'info', message: notes.join(' ') });
  });

export const setTabProject = (tabId: string, projectId: string | null) =>
  updateTab(tabId, { projectId });

export function closeTab(id: string): void {
  const tab = getTab(id);
  if (!tab) return;
  const close = () => {
    if (isUnsaved(tab)) openDialog({ kind: 'close-tab', tabId: id });
    else discardTab(id);
  };
  if (!isOpen(id)) return close();
  openDialog({
    kind: 'confirm',
    title: 'Disconnect and close the tab?',
    message: 'The connection of this tab is still open. Its messages are not kept.',
    confirm: 'Disconnect and close',
    run: close,
  });
}

export function discardTab(id: string): void {
  cancel(id);
  removeTabs([id]);
  forgetTab(id);
  attempt(() => unwrap(api.releaseResponse({ tabId: id })));
}

const requestOf = (tab: { recordId: string | null }) => getReady().requests.get(tab.recordId ?? '');
const recordOf = (
  { kind, recordId }: SavedTab,
  { requests, documents }: Ready = getReady(),
): RequestRecord | DocumentRecord | undefined =>
  kind === 'document'
    ? documents.get(recordId ?? '')
    : kind === 'request'
      ? requests.get(recordId ?? '')
      : undefined;

export function editRequest(tabId: string, changes: Partial<RequestContent>): void {
  const tab = getTab(tabId);
  if (tab) replaceTab(withEdit(tab, requestOf(tab), changes));
}

export function editDocument(tabId: string, text: string): void {
  const tab = getTab(tabId);
  if (tab) replaceTab(withText(tab, getReady().documents.get(tab.recordId ?? ''), text));
}

/** Everyone who will see what is saved to this record. */
const rootsOf = (record: RequestRecord | DocumentRecord): string[] =>
  [record.projectId, record.id].filter((id) => id !== null);

/** Saves the edits in a tab. Asks for a name and place if there is nothing to save them to. */
export function saveTab(tabId: string, then?: () => void): void {
  const tab = getTab(tabId);
  if (!tab || (tab.kind !== 'request' && tab.kind !== 'document')) return;
  const record = recordOf(tab);
  // Without the right to change it, a copy is saved instead.
  if (!record || !canEdit(record.projectId ?? record.id)) return saveCopy(tabId, then);
  if (!isUnsaved(tab)) return then?.();
  if (conflictsOf(tab, record).length > 0)
    return resolveConflicts(tabId, () => saveTab(tabId, then));
  const places =
    'content' in record
      ? hasSecretText(tab.text ?? '') && !hasSecretText(record.content)
        ? ['Text']
        : []
      : newPlaces(contentOf(record), tabContent(tab, record));
  confirmSecrets(rootsOf(record), places, () => attempt(() => saveEdits(tabId, then)));
}

export function saveCopy(tabId: string, then?: () => void): void {
  const tab = getTab(tabId);
  if (!tab) return;
  const next = then && { then };
  if (tab.kind === 'document') {
    openDialog({ kind: 'save-document', documentId: tab.recordId, tabId, ...next });
  } else openDialog({ kind: 'save-request', tabId, ...next });
}

async function saveEdits(tabId: string, then?: () => void): Promise<void> {
  const tab = getTab(tabId);
  const record = tab && recordOf(tab);
  if (!tab || !record || saving.has(tabId)) return;
  const base = tab.draftBaseRevision ?? record.revision;
  const { id } = record;
  const type = 'content' in record ? 'document' : 'request';
  saving.add(tabId);
  try {
    if ('content' in record) {
      const content = tab.text ?? record.content;
      await edit({ kind: 'updateDocument', id, base, content });
      settleEdits(tabId, { textBase: content });
    } else {
      const draft = tabContent(tab, record);
      const fields = changedFields(contentOf(record), draft);
      const changes = Object.fromEntries(fields.map((field) => [field, draft[field]]));
      await edit({ kind: 'updateRequest', id, base, changes });
      settleEdits(tabId, { draftBase: draft });
    }
  } catch (error) {
    saving.delete(tabId);
    if (!isConflict(error)) throw error;
    await waitForNewer({ type, id }, base);
    settleEdits(tabId, {});
    const now = getTab(tabId);
    if (!now) return;
    if (conflictsOf(now, recordOf(now)).length > 0) {
      resolveConflicts(tabId, () => saveTab(tabId, then));
      return;
    }
    throw new Error(
      'Someone else saved a change at the same moment. Your edits are still here. Save again.',
      { cause: error },
    );
  } finally {
    saving.delete(tabId);
  }
  then?.();
}

/** After saving, keeps only what was typed since, based on what is saved now. */
function settleEdits(tabId: string, base: Pick<Partial<SavedTab>, 'draftBase' | 'textBase'>): void {
  const tab = getTab(tabId);
  const record = tab && recordOf(tab);
  if (!record || !isUnsaved(tab)) return;
  replaceTab(withLatest({ ...tab, ...base }, record));
}

/** Shows both versions of everything that this user and someone else have changed. */
export function resolveConflicts(tabId: string, then?: () => void): void {
  const tab = getTab(tabId);
  const record = tab && recordOf(tab);
  if (!record) return;
  const draft = 'content' in record ? undefined : tabContent(tab, record);
  const parts = conflictsOf(tab, record).map((id) => ({
    id,
    label: fieldLabel(id),
    mine: draft ? describePart(draft, id) : (tab.text ?? ''),
    theirs: 'content' in record ? record.content : describePart(contentOf(record), id),
  }));
  askConflict({
    ...{ id: tabId, name: record.name, who: personName(record.updatedBy), parts, canWait: true },
    resolve: (choices) => {
      const current = getTab(tabId);
      if (!current) return;
      // What was compared is the new base. Anything newer is found again as a conflict.
      if ('content' in record) {
        const text = choices.content === 'mine' ? current.text : record.content;
        replaceTab({ ...current, text, textBase: record.content });
      } else if (current.draft && current.draftBase) {
        let next = { base: current.draftBase, draft: current.draft };
        for (const { id } of parts) {
          next = settle(next, contentOf(record), id, choices[id] ?? 'mine');
        }
        replaceTab({ ...current, draft: next.draft, draftBase: next.base });
      }
      settleEdits(tabId, {});
      then?.();
    },
    saveCopy: () => saveCopy(tabId),
  });
}

export async function saveNewRequest(
  tabId: string,
  name: string,
  place: { projectId: string; folderId: string | null },
): Promise<void> {
  const tab = getTab(tabId);
  if (!tab) return;
  const content = tabContent(tab, requestOf(tab));
  const { id } = await make({ kind: 'createRequest', ...place, name, content });
  updateTab(tabId, { recordId: id });
  useUi.setState({ revealed: id });
  settleEdits(tabId, { draftBase: content });
}

/** Saves the text of a tab, or a document as it is, as a new document. */
export async function saveNewDocument(
  { documentId, tabId }: { documentId: string | null; tabId: string | null },
  name: string,
  projectId: string,
): Promise<void> {
  const tab = tabId === null ? undefined : getTab(tabId);
  const content = tab?.text ?? getReady().documents.get(documentId ?? '')?.content ?? '';
  const made = await make({ kind: 'createDocument', projectId, name, content });
  useUi.setState({ revealed: made.id });
  if (tab?.text !== undefined && tab.text !== null) {
    updateTab(tab.id, { recordId: made.id });
    settleEdits(tab.id, { textBase: content });
  } else openRecord(made);
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

export function flushTabs(): void {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const state = useTabs.getState();
  const { workspaceId } = state;
  if (workspaceId) attempt(() => unwrap(api.saveTabs({ workspaceId, saved: savedTabs(state) })));
}

async function loadTabs(workspaceId: string): Promise<void> {
  const { tabs, activeTabId } = await unwrap(api.getTabs({ workspaceId }));
  if (activeWorkspace(getReady()).id !== workspaceId) return;
  const ready = getReady();
  const exists = ({ kind, recordId }: SavedTab) => {
    const id = recordId ?? '';
    if (kind === 'settings' || kind === 'globals') return true;
    if (kind === 'cookies' || kind === 'network') return true;
    if (kind === 'docs') return ready.projects.has(id);
    if (kind === 'runner') return ready.projects.has(id) || ready.folders.has(id);
    if (kind === 'activity') return ready.projects.has(id) || ready.documents.has(id);
    return ready[`${kind}s`].has(id);
  };
  // Skip tabs whose record is gone, unless they hold unsaved edits.
  const usable = tabs
    .filter((tab) => tab.draft !== null || tab.text !== null || exists(tab))
    .map((tab) => {
      // Others may have saved something since these edits were made.
      const record = recordOf(tab);
      return record ? withLatest(tab, record) : tab;
    });
  const active = usable.find((tab) => tab.id === activeTabId) ?? usable.at(-1);
  useTabs.setState({ workspaceId, tabs: usable, activeTabId: active?.id ?? null });
}

/** Restores the tabs of the active workspace, and saves them as they change. */
export async function followTabs(): Promise<void> {
  await loadTabs(activeWorkspace(getReady()).id);
  tellViewing();
  useTabs.subscribe((state, before) => {
    tellViewing();
    const isSameWorkspace = state.workspaceId === before.workspaceId;
    const isChanged = state.tabs !== before.tabs || state.activeTabId !== before.activeTabId;
    if (!isSameWorkspace || !isChanged) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushTabs, 300);
  });
  useData.subscribe(({ ready }, { ready: before }) => {
    if (!ready) return;
    if (before) {
      closeLostTabs(before, ready);
      followRecords(before, ready);
    }
    tellViewing();
    const { id } = activeWorkspace(ready);
    if (id === useTabs.getState().workspaceId) return;
    flushTabs();
    useTabs.setState({ workspaceId: id, tabs: [], activeTabId: null });
    attempt(() => loadTabs(id));
  });
  window.addEventListener('pagehide', flushTabs);
}

// Sending

export function send(tabId: string): void {
  const tab = getTab(tabId);
  const { responses, workspaceId } = useTabs.getState();
  if (tab?.kind !== 'request' || !workspaceId || responses[tabId]?.status === 'sending') return;
  const request = tabContent(tab, requestOf(tab));
  if (typeOf(request) !== 'http') return sendMessage(tabId);
  const sendId = crypto.randomUUID();
  const previous = responses[tabId];
  setResponse(tabId, { status: 'sending', sendId, startedAt: Date.now() });

  const goBack = () =>
    useTabs.setState(({ responses }) => {
      const rest = Object.entries(responses).filter(([id]) => id !== tabId);
      if (previous) rest.push([tabId, previous]);
      return { responses: Object.fromEntries(rest) };
    });

  const record = requestOf(tab);
  const projectId = projectOfTab(tab);
  const name = record?.name ?? 'New request';
  const requestId = record?.id ?? null;
  unwrap(api.send({ sendId, tabId, workspaceId, requestId, projectId, name, request })).then(
    (answer) => {
      if (answer.status === 'approval') {
        goBack();
        askToRun(answer.scripts, () => send(tabId));
        return;
      }
      const { result } = answer;
      logSend(result);
      setResponse(tabId, { status: 'done', result, request });
    },
    (error: unknown) => {
      notify({ tone: 'error', message: messageOf(error) });
      goBack();
    },
  );
}

// Connections

export function connect(tabId: string): void {
  const tab = getTab(tabId);
  const { workspaceId } = useTabs.getState();
  if (tab?.kind !== 'request' || !workspaceId || isOpen(tabId)) return;
  const request = tabContent(tab, requestOf(tab));
  const everything = request.listeners.filter(asksForEverything);
  if (everything.length > 0) {
    const run = () => {
      for (const { id } of everything) agreed.add(id);
      connect(tabId);
    };
    openDialog({ ...everythingWarning, run });
    return;
  }
  const requestId = requestOf(tab)?.id ?? null;
  const projectId = projectOfTab(tab);
  attempt(() => unwrap(api.openConnection({ tabId, workspaceId, requestId, projectId, request })));
}

export const disconnect = (tabId: string, how: { code?: number; reason?: string } = {}) =>
  attempt(() => unwrap(api.closeConnection({ tabId, ...how })));

/** What the composer of a tab holds. Undefined if the tab has none. */
function composedIn(tabId: string): Outgoing | undefined {
  const tab = getTab(tabId);
  const type = tab?.kind === 'request' ? typeOf(tabContent(tab, requestOf(tab))) : 'http';
  return type === 'http' ? undefined : composed(tabId, type);
}

/** Sends a saved message, or what is in the composer of the tab. */
export function sendMessage(tabId: string, message = composedIn(tabId)): void {
  if (!message) return;
  if (useConnections.getState()[tabId]?.status.phase !== 'connected') {
    notify({ tone: 'info', message: 'Connect first, then send the message.' });
    return;
  }
  attempt(() => unwrap(api.sendMessage({ tabId, message: outgoingSchema.parse(message) })));
}

/** Changes which events are shown, in the request and in its open connection. */
export function chooseEvents(
  tabId: string,
  changes: { allEvents?: boolean; listeners?: Listener[] },
): void {
  const tab = getTab(tabId);
  if (!tab) return;
  const content = tabContent(tab, requestOf(tab));
  const { connection } = content;
  if (connection.type !== 'socketio') return;
  const { allEvents = connection.allEvents, listeners = content.listeners } = changes;
  editRequest(tabId, { connection: { ...connection, allEvents }, listeners });
  if (isOpen(tabId)) attempt(() => unwrap(api.chooseEvents({ tabId, allEvents, listeners })));
}

/** Subscriptions to everything that the user has agreed to, by their IDs. */
const agreed = new Set<string>();
const asksForEverything = (listener: Listener) =>
  listener.type === 'mqtt' &&
  listener.enabled &&
  isEverything(listener.topic) &&
  !agreed.has(listener.id);
const everythingWarning = {
  kind: 'confirm',
  title: 'Subscribe to every topic?',
  confirm: 'Subscribe',
  message:
    'The topic # brings all messages of the broker. On a busy one, that can be more than this computer and your network can handle.',
} as const;

/** Changes the subscriptions of a request. */
export const editSubscriptions = (tabId: string, listeners: Listener[]) =>
  editRequest(tabId, { listeners });

/** Brings an open connection in line with the subscriptions of its request. */
export function applySubscriptions(tabId: string): void {
  const tab = getTab(tabId);
  if (!tab || !isOpen(tabId)) return;
  const { listeners } = tabContent(tab, requestOf(tab));
  const everything = listeners.filter(asksForEverything);
  const ids = new Set(everything.map(({ id }) => id));
  const setEnabled = (enabled: boolean) => {
    const current = getTab(tabId);
    if (!current) return;
    const now = tabContent(current, requestOf(current)).listeners;
    editSubscriptions(
      tabId,
      now.map((listener) => (ids.has(listener.id) ? { ...listener, enabled } : listener)),
    );
  };
  if (everything.length > 0) {
    // It stays off unless the user agrees.
    setEnabled(false);
    const run = () => {
      for (const id of ids) agreed.add(id);
      setEnabled(true);
      applySubscriptions(tabId);
    };
    openDialog({ ...everythingWarning, run });
  }
  const chosen = listeners.filter(({ id }) => !ids.has(id));
  attempt(() => unwrap(api.chooseEvents({ tabId, allEvents: false, listeners: chosen })));
}

const messagesOf = (tabId: string): readonly SavedMessage[] => {
  const tab = getTab(tabId);
  return tab ? tabContent(tab, requestOf(tab)).messages : [];
};

/** Adds what is in the composer to the request. It is kept once the request is saved. */
export function keepMessage(tabId: string): void {
  const message = composedIn(tabId);
  if (!message) return;
  const text =
    message.type === 'socketio'
      ? message.event
      : message.type === 'mqtt'
        ? message.topic
        : describeMessage(message);
  const name = text.replace(/\s+/g, ' ').trim().slice(0, 40) || 'Message';
  askName('Save message', 'Save', name, (chosen) => {
    const saved = { ...message, id: crypto.randomUUID(), name: chosen };
    editRequest(tabId, { messages: [...messagesOf(tabId), saved] });
    return Promise.resolve();
  });
}

const changeMessage = (tabId: string, id: string, change: (m: SavedMessage) => SavedMessage) =>
  editRequest(tabId, { messages: messagesOf(tabId).map((m) => (m.id === id ? change(m) : m)) });

export const renameMessage = (tabId: string, { id, name }: SavedMessage) =>
  askName('Rename message', 'Rename', name, (next) => {
    changeMessage(tabId, id, (message) => ({ ...message, name: next }));
    return Promise.resolve();
  });
export function replaceMessage(tabId: string, { id }: SavedMessage): void {
  const message = composedIn(tabId);
  if (message) changeMessage(tabId, id, ({ name }) => ({ ...message, id, name }));
}
export const deleteMessage = (tabId: string, { id }: SavedMessage) =>
  editRequest(tabId, { messages: messagesOf(tabId).filter((m) => m.id !== id) });

/** Puts a saved message in the composer. Asks before it replaces something typed. */
export function editMessage(tabId: string, message: SavedMessage): void {
  const current = composedIn(tabId);
  if (!current) return;
  const isSame = (other: Outgoing) =>
    JSON.stringify(outgoingSchema.parse(other)) === JSON.stringify(outgoingSchema.parse(current));
  const isKnown = isSame(emptyOutgoing[current.type]) || messagesOf(tabId).some(isSame);
  const run = () => compose(tabId, outgoingSchema.parse(message));
  if (isKnown || describeMessage(current) === '') return run();
  openDialog({
    ...{ kind: 'confirm', title: `Put “${message.name}” in the editor?`, confirm: 'Replace', run },
    message: 'It replaces the message you have typed, which is not saved.',
  });
}

const saveFile = (save: () => Promise<string | null>) =>
  attempt(async () => {
    const name = await save();
    if (name) notify({ tone: 'info', message: `Saved “${name}”` });
  });
export const saveMessageToFile = (tabId: string, seq: number) =>
  saveFile(() => unwrap(api.saveMessage({ tabId, seq })));
export const exportMessages = (tabId: string) =>
  saveFile(() => unwrap(api.exportMessages({ tabId })));

/** Shows scripts that someone else wrote. `run` starts once the user has allowed them. */
export const askToRun = (scripts: readonly ScriptToApprove[], run: () => void) =>
  openDialog({ kind: 'approve-scripts', scripts, run });

export function cancel(tabId: string): void {
  const response = useTabs.getState().responses[tabId];
  if (response?.status === 'sending') {
    attempt(() => unwrap(api.cancel({ sendId: response.sendId })));
  }
}

export const saveResponseToFile = (responseId: string) =>
  attempt(async () => {
    const name = await unwrap(api.saveResponse({ responseId }));
    if (name) notify({ tone: 'info', message: `Saved “${name}”` });
  });

export function saveAsExample(
  tabId: string,
  responseId: string,
  request: RequestContent,
  response: { headers: HeaderList; body: Uint8Array },
): void {
  const record = requestOf(getTab(tabId) ?? { recordId: null });
  if (!record) {
    notify({ tone: 'info', message: 'Save the request first. Examples are kept with it.' });
    return;
  }
  if (!canEdit(record.projectId)) {
    notify({
      tone: 'info',
      message:
        'You cannot add examples here now, because you can only view it or its owner is offline. Save a copy of the request first.',
    });
    return;
  }
  const places = isShared(record.projectId)
    ? [
        ...findInRequest(request),
        ...findInResponse(response.headers, new TextDecoder().decode(response.body)),
      ]
    : [];
  askName(
    'Save response as example',
    'Save',
    `${record.name.slice(0, 190)} example`,
    async (name) => {
      await unwrap(api.createExample({ requestId: record.id, name, request, responseId }));
      notify({ tone: 'info', message: `Saved the example “${name}”` });
    },
    places.length > 0
      ? `This project is shared, and these places look like they hold a secret: ${places.join(', ')}. Everyone with access will see it.`
      : undefined,
  );
}

export const openHistoryEntry = (id: string) =>
  attempt(async () => {
    const { request, requestId } = await unwrap(api.getHistoryEntry({ id }));
    openUnsaved(request, getReady().requests.get(requestId ?? '')?.projectId);
  });

// Commands

const isDialogOpen = () => {
  const { lan } = getReady();
  const { dialog, conflicts, isNameSkipped } = useUi.getState();
  return (
    dialog !== undefined ||
    conflicts.length > 0 ||
    lan.joining !== null ||
    (lan.device.name === null && !isNameSkipped)
  );
};

export function runCommand(command: Command): void {
  // While a dialog waits for an answer, the page behind it must not change.
  if (isDialogOpen()) {
    if (command === 'palette' && useUi.getState().dialog?.kind === 'palette') closeDialog();
    return;
  }
  const { activeTabId } = useTabs.getState();
  const { responsePosition } = getReady().settings;
  switch (command) {
    case 'new-workspace':
      return createWorkspace();
    case 'new-project':
      return createProject();
    case 'import':
      return openDialog({ kind: 'import' });
    case 'new-tab':
      return openUnsaved(emptyRequest());
    case 'close-tab':
      return activeTabId === null ? window.close() : closeTab(activeTabId);
    case 'save':
      return activeTabId === null ? undefined : saveTab(activeTabId);
    case 'send':
      return activeTabId === null ? undefined : send(activeTabId);
    case 'palette':
      return openDialog({ kind: 'palette' });
    case 'open-settings':
      return openSettings();
    case 'open-cookies':
      return openPage('cookies');
    case 'open-network':
      return openPage('network');
    case 'toggle-console':
      return useUi.setState(({ isConsoleOpen }) => ({ isConsoleOpen: !isConsoleOpen }));
    case 'toggle-layout':
      return updateSettings({
        responsePosition: responsePosition === 'below' ? 'beside' : 'below',
      });
  }
}

const shortcuts: Record<string, Command> = {
  t: 'new-tab',
  w: 'close-tab',
  s: 'save',
  Enter: 'send',
  k: 'palette',
  j: 'toggle-console',
  ',': 'open-settings',
};

export function shortcutText(command: Command): string | undefined {
  const key = Object.keys(shortcuts).find((k) => shortcuts[k] === command);
  if (!key) return undefined;
  const isMac = getReady().info.platform === 'darwin';
  const name = key === 'Enter' ? (isMac ? '↩' : 'Enter') : key.toUpperCase();
  return isMac ? `⌘${name}` : `Ctrl+${name}`;
}

/** Handles shortcuts before the focused control does, so they also work inside editors. */
export function handleShortcut(event: KeyboardEvent): void {
  const isMac = getReady().info.platform === 'darwin';
  if (event.ctrlKey && event.key === 'Tab' && !isDialogOpen()) {
    event.preventDefault();
    const { tabs, activeTabId } = useTabs.getState();
    const step = event.shiftKey ? tabs.length - 1 : 1;
    const index = tabs.findIndex((tab) => tab.id === activeTabId);
    const next = tabs[(index + step) % tabs.length];
    if (next) activateTab(next.id);
    return;
  }
  const isModified = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!isModified || event.altKey || event.shiftKey) return;
  const command = shortcuts[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  if (!command) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) runCommand(command);
}

/** Folders and projects of a workspace, indented, for choosing where to save. */
export function listPlaces(): {
  id: string;
  projectId: string;
  folderId: string | null;
  label: string;
}[] {
  const ready = getReady();
  const { id: workspaceId } = activeWorkspace(ready);
  const inside = (
    projectId: string,
    parentId: string | null,
    depth: number,
  ): ReturnType<typeof listPlaces> =>
    inOrder(
      [...ready.folders.values()].filter(
        (f) => f.projectId === projectId && f.parentId === parentId,
      ),
    ).flatMap((f) => [
      { id: f.id, projectId, folderId: f.id, label: `${'\u2003'.repeat(depth)}${f.name}` },
      ...inside(projectId, f.id, depth + 1),
    ]);
  const own = [...ready.projects.values()].filter(
    (p) => p.workspaceId === workspaceId && canEdit(p.id),
  );
  return inOrder(own).flatMap((p) => [
    { id: p.id, projectId: p.id, folderId: null, label: p.name },
    ...inside(p.id, null, 1),
  ]);
}
