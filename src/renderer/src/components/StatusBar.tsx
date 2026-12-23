import { Columns2, Cookie, Rows2, SquareTerminal } from 'lucide-react';
import { runCommand } from '../lib/actions.ts';
import { activeWorkspace, useReady } from '../stores/data.ts';
import { useUi } from '../stores/ui.ts';

const buttonStyle = 'flex h-full items-center gap-1.5 px-1.5 hover:bg-hover hover:text-ink';

export function StatusBar() {
  const { version, profile } = useReady((s) => s.info);
  const workspace = useReady((s) => activeWorkspace(s).name);
  const position = useReady((s) => s.settings.responsePosition);
  const isConsoleOpen = useUi((s) => s.isConsoleOpen);
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-panel px-1.5 text-xs text-muted">
      <button
        type="button"
        aria-pressed={isConsoleOpen}
        onClick={() => runCommand('toggle-console')}
        className={`${buttonStyle} ${isConsoleOpen ? 'text-accent' : ''}`}
      >
        <SquareTerminal size={13} /> Console
      </button>
      <button type="button" onClick={() => runCommand('open-cookies')} className={buttonStyle}>
        <Cookie size={13} /> Cookies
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
