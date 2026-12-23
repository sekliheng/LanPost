import { create } from 'zustand';
import type { Cookie } from '../../../shared/cookies.ts';
import type { ExportFormat } from '../../../shared/ipc.ts';
import type { RequestRecord } from '../../../shared/records.ts';
import type { ScriptToApprove } from '../../../shared/scripts.ts';

export interface Notice {
  id: number;
  message: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void };
}

export type Choice = 'mine' | 'theirs';

/** Two people changed the same thing. Nothing is replaced until this user has chosen. */
export interface ConflictQuestion {
  id: string;
  /** What it is about, such as the name of a request. */
  name: string;
  /** Who made the other change. */
  who: string;
  parts: { id: string; label: string; mine: string; theirs: string }[];
  resolve: (choices: Readonly<Record<string, Choice>>) => void;
  /** Set if closing the question keeps the edits. Else the user has to choose. */
  canWait?: boolean;
  saveCopy?: () => void;
}

export type OpenDialog =
  | {
      kind: 'name';
      title: string;
      initial: string;
      confirm: string;
      warning?: string;
      /** The dialog stays open and shows the message if this throws. */
      submit: (name: string) => Promise<void>;
    }
  | {
      kind: 'confirm';
      title: string;
      message: string;
      confirm: string;
      /** Takes something away for good. `confirm` then says what. */
      isDeletion?: boolean;
      run: () => void;
    }
  | { kind: 'save-request'; tabId: string; then?: () => void }
  | { kind: 'close-tab'; tabId: string }
  /** Disconnects with a code and reason. */
  | { kind: 'disconnect'; tabId: string }
  /** Puts a copy of a document, or the unsaved text of a tab, in one of our projects. */
  | { kind: 'save-document'; documentId: string | null; tabId: string | null; then?: () => void }
  /** Scripts from someone else that would run now. `run` starts it once they are allowed. */
  | { kind: 'approve-scripts'; scripts: readonly ScriptToApprove[]; run: () => void }
  | { kind: 'move'; itemId: string; name: string }
  | { kind: 'share'; rootId: string }
  | { kind: 'import' }
  | { kind: 'export'; projectId: string; format?: ExportFormat }
  /** Shows the request of a tab as code. */
  | { kind: 'code'; tabId: string }
  | { kind: 'pick-request'; projectId: string; choose: (request: RequestRecord) => void }
  /** `cookie` is null for a new one. */
  | { kind: 'cookie'; workspaceId: string; cookie: Cookie | null }
  | { kind: 'palette' };

export type SidebarView = 'projects' | 'environments' | 'history';

interface UiState {
  notice: Notice | undefined;
  dialog: OpenDialog | undefined;
  /** Shown one at a time, when no other dialog is open. */
  conflicts: readonly ConflictQuestion[];
  sidebarView: SidebarView;
  isConsoleOpen: boolean;
  /** The user has closed the question for a device name. It is asked again next time. */
  isNameSkipped: boolean;
  /** The item the sidebar tree should bring into view. */
  revealed: string | undefined;
}

export const useUi = create<UiState>(() => ({
  notice: undefined,
  dialog: undefined,
  conflicts: [],
  sidebarView: 'projects',
  isConsoleOpen: false,
  isNameSkipped: false,
  revealed: undefined,
}));

let nextNotice = 1;

export const notify = (notice: Omit<Notice, 'id'>) =>
  useUi.setState({ notice: { ...notice, id: nextNotice++ } });
export const dismissNotice = () => useUi.setState({ notice: undefined });
export const openDialog = (dialog: OpenDialog) => useUi.setState({ dialog });
export const closeDialog = () => useUi.setState({ dialog: undefined });

export const askConflict = (question: ConflictQuestion) =>
  useUi.setState(({ conflicts }) => ({
    conflicts: [...conflicts.filter(({ id }) => id !== question.id), question],
  }));
export const closeConflict = (id: string) =>
  useUi.setState(({ conflicts }) => ({ conflicts: conflicts.filter((c) => c.id !== id) }));
