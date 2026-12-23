import { create } from 'zustand';
import type { Exchange, Failure, SendResult } from '../../../shared/http.ts';
import { scriptKindLabels, type LogLine, type ScriptReport } from '../../../shared/scripts.ts';

const ENTRIES_KEPT = 200;

export interface SentEntry {
  type: 'sent';
  id: string;
  sentAt: number;
  exchange: Exchange;
  /** Set on the last request of a send that failed. */
  failure: Failure | undefined;
}
export interface ScriptEntry {
  type: 'script';
  id: string;
  sentAt: number;
  /** Which script it was. */
  source: string;
  lines: readonly LogLine[];
}
export type ConsoleEntry = SentEntry | ScriptEntry;

export const useConsole = create<{ entries: readonly ConsoleEntry[] }>(() => ({ entries: [] }));

/** What each script wrote, with the error that stopped it as its last line. */
export function linesByScript({ logs, errors }: ScriptReport): [string, LogLine[]][] {
  const lines = new Map<string, LogLine[]>();
  const failed = errors.map(({ source, message }) => ({
    ...{ source, level: 'error' as const },
    text: message,
  }));
  for (const { source, ...line } of [...logs, ...failed]) {
    const known = lines.get(source);
    if (known) known.push(line);
    else lines.set(source, [line]);
  }
  return [...lines];
}

export function logSend({ sentAt, exchanges, outcome, report }: SendResult): void {
  const scripts = linesByScript(report).map(([source, lines]): ScriptEntry => ({
    ...{ type: 'script', id: crypto.randomUUID(), sentAt },
    ...{ source, lines },
  }));
  const isBefore = ({ source }: ScriptEntry) => source.endsWith(scriptKindLabels.preRequest);
  const sent = exchanges.map((exchange, index): SentEntry => ({
    ...{ type: 'sent', id: crypto.randomUUID(), sentAt, exchange },
    failure: !outcome.ok && index === exchanges.length - 1 ? outcome.failure : undefined,
  }));
  const added = [
    ...scripts.filter(isBefore),
    ...sent,
    ...scripts.filter((entry) => !isBefore(entry)),
  ];
  useConsole.setState(({ entries }) => ({ entries: [...entries, ...added].slice(-ENTRIES_KEPT) }));
}

export const clearConsole = () => useConsole.setState({ entries: [] });
