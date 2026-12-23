import { create } from 'zustand';
import type { Cookie } from '../../../shared/cookies.ts';

export interface Notice {
  id: number;
  message: string;
  tone: 'info' | 'error';
  action?: { label: string; run: () => void };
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
  | { kind: 'confirm'; title: string; message: string; confirm: string; run: () => void }
  | { kind: 'save-request'; tabId: string; then?: () => void }
  | { kind: 'close-tab'; tabId: string }
  | { kind: 'share'; projectId: string }
  /** `cookie` is null for a new one. */
  | { kind: 'cookie'; workspaceId: string; cookie: Cookie | null }
  | { kind: 'palette' };

export type SidebarView = 'projects' | 'environments' | 'history';

interface UiState {
  notice: Notice | undefined;
  dialog: OpenDialog | undefined;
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
