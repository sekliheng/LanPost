import { Columns2, Cookie, Network, Rows2, SquareTerminal } from 'lucide-react';
import type { LanState } from '../../../shared/lan.ts';
import { runCommand } from '../lib/actions.ts';
import { activeWorkspace, useReady } from '../stores/data.ts';
import { useUi } from '../stores/ui.ts';

const buttonStyle = 'flex h-full items-center gap-1.5 px-1.5 hover:bg-raised hover:text-ink';

function lanText({ status, peers, presence }: LanState): string {
  if (status === 'off') return 'LAN sharing off';
  if (status === 'starting') return 'LAN sharing starting…';
  if (status === 'error') return 'LAN sharing problem';
  if (peers.some((peer) => peer.link?.status === 'blocked')) return 'LAN connection blocked';
  const online = new Set(presence.flatMap(({ people }) => people.map((p) => p.deviceId))).size;
  return online > 0 ? `LAN sharing on, ${online} online` : 'LAN sharing on';
}

export function StatusBar() {
  const { version, profile } = useReady((s) => s.info);
  const workspace = useReady((s) => activeWorkspace(s).name);
  const position = useReady((s) => s.settings.responsePosition);
  const lan = useReady((s) => s.lan);
  const isConsoleOpen = useUi((s) => s.isConsoleOpen);
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-panel px-1.5 text-xs text-muted">
      <button
        type="button"
        aria-pressed={isConsoleOpen}
        onClick={() => runCommand('toggle-console')}
        className={`${buttonStyle} ${isConsoleOpen ? 'text-brand' : ''}`}
      >
        <SquareTerminal size={13} /> Console
      </button>
      <button type="button" onClick={() => runCommand('open-cookies')} className={buttonStyle}>
        <Cookie size={13} /> Cookies
      </button>
      <button type="button" onClick={() => runCommand('open-network')} className={buttonStyle}>
        <Network size={13} className={lan.status === 'on' ? 'text-success' : ''} /> {lanText(lan)}
      </button>
      <span className="min-w-0 flex-1 truncate">{workspace}</span>
      <button type="button" onClick={() => runCommand('toggle-layout')} className={buttonStyle}>
        {position === 'below' ? <Columns2 size={13} /> : <Rows2 size={13} />}
        {position === 'below' ? 'Response beside' : 'Response below'}
      </button>
      {profile !== 'default' && <span>Profile: {profile}</span>}
      <span className="pr-1.5">v{version}</span>
    </footer>
  );
}
