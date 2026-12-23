import {
  AlertCircle,
  ChevronDown,
  LoaderCircle,
  Plug,
  Unplug,
  type LucideIcon,
} from 'lucide-react';
import { isOpenPhase, phaseLabels, type Phase } from '../../../../shared/realtime/connection.ts';
import { typeLabels } from '../../../../shared/realtime/request.ts';
import { badgeOf, typeOf, type RequestContent } from '../../../../shared/requests.ts';
import { connect, disconnect, editRequest } from '../../lib/actions.ts';
import { useConnections } from '../../stores/connections.ts';
import { openDialog } from '../../stores/ui.ts';
import { SaveButton, UrlField } from '../RequestEditor.tsx';
import { Button, inputStyle, methodColor } from '../ui.tsx';

const waiting = { Icon: LoaderCircle, style: 'text-warning animate-spin' };
const phaseLooks: Record<Phase, { Icon: LucideIcon; style: string }> = {
  disconnected: { Icon: Unplug, style: 'text-field' },
  connecting: waiting,
  connected: { Icon: Plug, style: 'text-success' },
  reconnecting: waiting,
  disconnecting: waiting,
  error: { Icon: AlertCircle, style: 'text-danger' },
};

/** Differs in shape as well as color. */
export function PhaseIcon({ phase }: { phase: Phase }) {
  const { Icon, style } = phaseLooks[phase];
  return (
    <span aria-hidden title={phaseLabels[phase]} className="shrink-0">
      <Icon size={12} className={style} />
    </span>
  );
}

export const usePhase = (tabId: string): Phase =>
  useConnections((s) => s[tabId]?.status.phase) ?? 'disconnected';

/** The state of the connection of a tab, for the list of tabs. */
export function TabPhase({ tabId }: { tabId: string }) {
  const phase = usePhase(tabId);
  if (phase === 'disconnected') return null;
  return (
    <>
      <PhaseIcon phase={phase} />
      <span className="sr-only">{phaseLabels[phase]}:</span>
    </>
  );
}

const placeholders = {
  websocket: 'Enter a URL, such as ws://localhost:3000/chat',
  socketio: 'Enter a URL, such as http://localhost:3000',
  mqtt: 'Enter a broker, such as mqtt://localhost:1883',
};

export function ConnectionBar({
  tabId,
  content,
  canSave,
  isCopy,
}: {
  tabId: string;
  content: RequestContent;
  canSave: boolean;
  isCopy: boolean;
}) {
  const phase = usePhase(tabId);
  const type = typeOf(content);
  if (type === 'http') return null;
  return (
    <form
      className="flex shrink-0 gap-2 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        connect(tabId);
      }}
    >
      <div className="flex min-w-0 flex-1">
        <span
          title={typeLabels[type]}
          className={`${inputStyle} flex h-8 w-14 shrink-0 items-center justify-center rounded-r-none border-r-0 font-semibold ${methodColor(badgeOf(content))}`}
        >
          {badgeOf(content)}
        </span>
        <UrlField
          placeholder={placeholders[type]}
          content={content}
          edit={(changes) => editRequest(tabId, changes)}
        />
      </div>
      <ConnectButton tabId={tabId} phase={phase} hasCloseCodes={type === 'websocket'} />
      <SaveButton {...{ tabId, canSave, isCopy }} />
    </form>
  );
}

const waitingLabels: Record<Phase, string> = {
  ...{ disconnected: 'Connect', error: 'Connect', connected: 'Disconnect' },
  ...{ connecting: 'Cancel', reconnecting: 'Stop', disconnecting: 'Disconnecting…' },
};

function ConnectButton({
  tabId,
  phase,
  hasCloseCodes,
}: {
  tabId: string;
  phase: Phase;
  hasCloseCodes: boolean;
}) {
  if (!isOpenPhase(phase)) {
    return (
      <Button type="submit" variant="primary" className="h-8 w-28 justify-center">
        Connect
      </Button>
    );
  }
  if (phase === 'connected' && hasCloseCodes) {
    return (
      <div className="flex">
        <Button
          className="h-8 w-22 justify-center rounded-r-none"
          onClick={() => disconnect(tabId)}
        >
          Disconnect
        </Button>
        <Button
          className="h-8 rounded-l-none border-l-0 px-1"
          aria-label="Disconnect with a code…"
          title="Disconnect with a code…"
          onClick={() => openDialog({ kind: 'disconnect', tabId })}
        >
          <ChevronDown size={14} />
        </Button>
      </div>
    );
  }
  return (
    <Button
      className="h-8 w-28 justify-center"
      disabled={phase === 'disconnecting'}
      onClick={() => disconnect(tabId)}
    >
      {waitingLabels[phase]}
    </Button>
  );
}
