import { create } from 'zustand';
import type { Exchange, Failure } from '../../../shared/http.ts';

const ENTRIES_KEPT = 200;

export interface ConsoleEntry {
  id: string;
  sentAt: number;
  exchange: Exchange;
  /** Set on the last request of a send that failed. */
  failure: Failure | undefined;
}

export const useConsole = create<{ entries: readonly ConsoleEntry[] }>(() => ({ entries: [] }));

export const logExchanges = (added: readonly Omit<ConsoleEntry, 'id'>[]) =>
  useConsole.setState(({ entries }) => ({
    entries: [...entries, ...added.map((e) => ({ ...e, id: crypto.randomUUID() }))].slice(
      -ENTRIES_KEPT,
    ),
  }));

export const clearConsole = () => useConsole.setState({ entries: [] });
