import { findInRequest, findInResponse } from '../../../shared/findSecrets.ts';
import type { HeaderList } from '../../../shared/records.ts';
import type { Command } from '../../../shared/ipc.ts';
import type { RecordRef } from '../../../shared/records.ts';
import {
  changedFields,
  contentOf,
  emptyRequest,
  type RequestContent,
} from '../../../shared/requests.ts';
import type { Tab as SavedTab, TabKind } from '../../../shared/tabs.ts';
import type { Settings } from '../../../shared/settings.ts';
import { logExchanges } from '../stores/console.ts';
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
  tabContent,
  updateTab,
  useTabs,
  withEdit,
} from '../stores/tabs.ts';
import { closeDialog, notify, openDialog, useUi } from '../stores/ui.ts';
import { api, messageOf, unwrap } from './api.ts';
import { projectOfTab } from './variables.ts';
import {
  confirmSecrets,
  hostOf,
  isSharedByUs,
  newPlaces,
  placesInside,
  projectOfItem,
  projectOfOpenItem,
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

// Workspaces

export const switchWorkspace = (id: string) => updateSettings({ activeWorkspaceId: id });

export const createWorkspace = () =>
  askName('New workspace', 'Create', '', async (name) => {
    const { id } = await unwrap(api.createWorkspace({ name }));
    switchWorkspace(id);
  });

export function renameWorkspace(): void {
  const { id, name } = activeWorkspace(getReady());
  askName('Rename workspace', 'Rename', name, async (next) => {
    await unwrap(api.renameWorkspace({ id, name: next }));
  });
}

export function deleteWorkspace(): void {
  const { id, name } = activeWorkspace(getReady());
  attempt(async () => {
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
  });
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
    const { id } = await unwrap(api.createFolder({ projectId, parentId: folderId, name }));
    useUi.setState({ revealed: id });
  });

export const createRequest = (parent: RecordRef) =>
  attempt(async () => {
    const place = { ...placeIn(parent), name: 'New request', content: emptyRequest() };
    const { id } = await unwrap(api.createRequest(place));
    useUi.setState({ revealed: id });
    openRecord({ type: 'request', id });
  });

export const renameItem = (item: RecordRef, name: string) =>
  askName(`Rename ${item.type}`, 'Rename', name, async (next) => {
    await unwrap(api.renameItem({ item, name: next }));
  });

export const duplicateItem = (item: RecordRef) =>
  attempt(async () => {
    const copy = await unwrap(api.duplicateItem(item));
    useUi.setState({ revealed: copy.id });
    openRecord(copy);
  });

export const deleteItem = (item: RecordRef, name: string) =>
  attempt(async () => {
    const deleted = await unwrap(api.deleteItem(item));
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
            await unwrap(api.restoreItems(deleted));
            useTabs.setState(({ tabs }) => ({
              tabs: [...tabs, ...closing.filter((c) => !tabs.some((t) => t.id === c.id))],
            }));
          }),
      },
    });
  });

export function moveItem(item: RecordRef, parent: RecordRef | null, beforeId: string | null): void {
  const move = () => attempt(() => unwrap(api.moveItem({ item, parent, beforeId })));
  const target = parent ? projectOfItem(parent) : undefined;
  if (target === projectOfItem(item)) move();
  else confirmSecrets(target, placesInside(item), move);
}

// Sharing

export const openShare = (projectId: string) => openDialog({ kind: 'share', projectId });

export const copyText = (text: string) =>
  attempt(async () => {
    await unwrap(api.copyText({ text }));
    notify({ tone: 'info', message: 'Copied' });
  });

export function leaveProject(projectId: string): void {
  const name = getReady().projects.get(projectId)?.name;
  openDialog({
    kind: 'confirm',
    title: `Leave “${name}”?`,
    message: 'It is removed from this computer. Its owner has to share it again to bring it back.',
    confirm: 'Leave',
    run: () => attempt(() => unwrap(api.leaveProject({ projectId }))),
  });
}

let toldViewing = 'null';

/** Tells people in a shared project which of its items is open here. */
function tellViewing(): void {
  const { tabs, activeTabId } = useTabs.getState();
  const tab = tabs.find(({ id }) => id === activeTabId);
  const projectId = tab && projectOfOpenItem(tab);
  const isShared = projectId && (isSharedByUs(projectId) || hostOf(projectId) !== null);
  const item = isShared && tab.recordId ? { projectId, id: tab.recordId } : null;
  const text = JSON.stringify(item);
  if (text === toldViewing) return;
  toldViewing = text;
  attempt(() => unwrap(api.setViewing({ item })));
}

/** Closes tabs of shared items that their owner has removed, unless they hold unsaved edits. */
function closeLostTabs(before: Ready, now: Ready): void {
  if (before.projects === now.projects && before.folders === now.folders) {
    const isSame = before.requests === now.requests && before.examples === now.examples;
    if (isSame && before.environments === now.environments) return;
  }
  const lost = useTabs.getState().tabs.filter((tab) => {
    const projectId = projectOfOpenItem(tab, before);
    return (
      projectId !== undefined &&
      hostOf(projectId, before) !== null &&
      projectOfOpenItem(tab, now) === undefined &&
      !isUnsaved(tab)
    );
  });
  for (const { id } of lost) discardTab(id);
}

// Environments

export const createEnvironment = (projectId: string) =>
  askName('New environment', 'Create', '', async (name) => {
    const { id } = await unwrap(api.createEnvironment({ projectId, name }));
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
  if (type === 'request' || type === 'example' || type === 'environment') {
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

export const openUnsaved = (content: RequestContent, projectId = currentProject()) =>
  openTab(newTab({ draft: content, projectId }));

export const setTabProject = (tabId: string, projectId: string | null) =>
  updateTab(tabId, { projectId });

export function closeTab(id: string): void {
  const tab = getTab(id);
  if (!tab) return;
  if (isUnsaved(tab)) openDialog({ kind: 'close-tab', tabId: id });
  else discardTab(id);
}

export function discardTab(id: string): void {
  cancel(id);
  removeTabs([id]);
  forgetTab(id);
  attempt(() => unwrap(api.releaseResponse({ tabId: id })));
}

const recordOf = (tab: { recordId: string | null }) => getReady().requests.get(tab.recordId ?? '');

export function editRequest(tabId: string, changes: Partial<RequestContent>): void {
  const tab = getTab(tabId);
  if (tab) updateTab(tabId, withEdit(tab, recordOf(tab), changes));
}

/** Saves the edits in a tab. Asks for a name and place if the request is new. */
export function saveTab(tabId: string, then?: () => void): void {
  const tab = getTab(tabId);
  if (tab?.kind !== 'request') return;
  const record = recordOf(tab);
  // Only its owner can change a shared request, so a copy is saved instead.
  if (!record || hostOf(record.projectId) !== null) {
    openDialog({ kind: 'save-request', tabId, ...(then && { then }) });
    return;
  }
  const { draft } = tab;
  if (!draft) return;
  const before = contentOf(record);
  const save = async () => {
    const fields = changedFields(before, draft);
    const changes = Object.fromEntries(fields.map((field) => [field, draft[field]]));
    await unwrap(api.updateRequest({ id: record.id, changes }));
    settleDraft(tabId, draft);
    then?.();
  };
  confirmSecrets(record.projectId, newPlaces(before, draft), () => attempt(save));
}

export async function saveNewRequest(
  tabId: string,
  name: string,
  place: { projectId: string; folderId: string | null },
): Promise<void> {
  const tab = getTab(tabId);
  if (!tab) return;
  const content = tabContent(tab, recordOf(tab));
  const { id } = await unwrap(api.createRequest({ ...place, name, content }));
  updateTab(tabId, { recordId: id });
  useUi.setState({ revealed: id });
  settleDraft(tabId, content);
}

/** Clears the draft, unless more was typed while it was being saved. */
function settleDraft(tabId: string, saved: RequestContent): void {
  const tab = getTab(tabId);
  if (!tab?.draft) return;
  const isSame = changedFields(saved, tab.draft).length === 0;
  const revision = recordOf(tab)?.revision ?? null;
  updateTab(
    tabId,
    isSame ? { draft: null, draftBaseRevision: null } : { draftBaseRevision: revision },
  );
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
    return ready[`${kind}s`].has(id);
  };
  // Skip tabs whose record is gone, unless they hold unsaved edits.
  const usable = tabs.filter((tab) => tab.draft !== null || exists(tab));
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
    if (before) closeLostTabs(before, ready);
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
  const request = tabContent(tab, recordOf(tab));
  const sendId = crypto.randomUUID();
  const previous = responses[tabId];
  setResponse(tabId, { status: 'sending', sendId, startedAt: Date.now() });

  const requestId = recordOf(tab)?.id ?? null;
  unwrap(
    api.send({ sendId, tabId, workspaceId, requestId, projectId: projectOfTab(tab), request }),
  ).then(
    (result) => {
      const { exchanges, outcome, sentAt } = result;
      logExchanges(
        exchanges.map((exchange, index) => ({
          sentAt,
          exchange,
          failure: !outcome.ok && index === exchanges.length - 1 ? outcome.failure : undefined,
        })),
      );
      setResponse(tabId, { status: 'done', result, request });
    },
    (error: unknown) => {
      notify({ tone: 'error', message: messageOf(error) });
      useTabs.setState(({ responses }) => {
        const rest = Object.entries(responses).filter(([id]) => id !== tabId);
        if (previous) rest.push([tabId, previous]);
        return { responses: Object.fromEntries(rest) };
      });
    },
  );
}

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
  const record = recordOf(getTab(tabId) ?? { recordId: null });
  if (!record) {
    notify({ tone: 'info', message: 'Save the request first. Examples are kept with it.' });
    return;
  }
  if (hostOf(record.projectId) !== null) {
    notify({
      tone: 'info',
      message: 'Only the owner can add examples here. Save a copy of the request first.',
    });
    return;
  }
  const places = isSharedByUs(record.projectId)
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
  const { dialog, isNameSkipped } = useUi.getState();
  return (
    dialog !== undefined || lan.joining !== null || (lan.device.name === null && !isNameSkipped)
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
    (p) => p.workspaceId === workspaceId && p.hostPeerId === null,
  );
  return inOrder(own).flatMap((p) => [
    { id: p.id, projectId: p.id, folderId: null, label: p.name },
    ...inside(p.id, null, 1),
  ]);
}
