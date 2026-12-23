import { create } from 'zustand';
import type { RunOptions, RunResult, RunState } from '../../../shared/runner.ts';
import type { ScriptToApprove } from '../../../shared/scripts.ts';
import { api, unwrap } from '../lib/api.ts';
import { useTabs } from './tabs.ts';

export interface RunView {
  runId: string;
  state: RunState;
  total: number;
  results: readonly RunResult[];
}

/** The latest run of each runner tab. */
export const useRuns = create<Readonly<Record<string, RunView>>>(() => ({}));

const without = (runs: Readonly<Record<string, RunView>>, tabId: string) =>
  Object.fromEntries(Object.entries(runs).filter(([id]) => id !== tabId));

const release = (runId: string) => void api.releaseRun({ runId });

/** Starts a run. Returns the scripts that have to be allowed first, if there are any. */
export async function startRun(
  tabId: string,
  options: RunOptions,
): Promise<readonly ScriptToApprove[]> {
  const previous = useRuns.getState()[tabId];
  const runId = crypto.randomUUID();
  const total = options.requestIds.length * options.iterations;
  const goBack = () =>
    useRuns.setState(
      (runs) => ({ ...without(runs, tabId), ...(previous && { [tabId]: previous }) }),
      true,
    );
  // Known before main answers, so that no result is missed.
  useRuns.setState({ [tabId]: { runId, state: 'running', total, results: [] } });
  try {
    const answer = await unwrap(api.startRun({ runId, options }));
    if (answer.status === 'approval') {
      goBack();
      return answer.scripts;
    }
    if (previous) release(previous.runId);
    const now = useRuns.getState()[tabId];
    if (now?.runId === runId) useRuns.setState({ [tabId]: { ...now, total: answer.total } });
    // The tab was closed in the meantime.
    else release(runId);
    return [];
  } catch (error) {
    goBack();
    throw error;
  }
}

export function followRuns(): void {
  api.onEvent((event) => {
    if (event.type !== 'run') return;
    const { runId, state, results } = event;
    const found = Object.entries(useRuns.getState()).find(([, run]) => run.runId === runId);
    if (!found) return;
    const [tabId, run] = found;
    useRuns.setState({ [tabId]: { ...run, state, results: [...run.results, ...results] } });
  });
  // A run belongs to its tab, and ends with it.
  useTabs.subscribe(({ tabs }, before) => {
    if (tabs === before.tabs) return;
    for (const [tabId, { runId }] of Object.entries(useRuns.getState())) {
      if (tabs.some((tab) => tab.id === tabId)) continue;
      release(runId);
      useRuns.setState((runs) => without(runs, tabId), true);
    }
  });
  window.addEventListener('pagehide', () => {
    for (const { runId } of Object.values(useRuns.getState())) release(runId);
  });
}
