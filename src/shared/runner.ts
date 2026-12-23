import { z } from 'zod';
import { scriptReportSchema } from './scripts.ts';

export const MAX_ITERATIONS = 50_000;
/** Requests times iterations. Every result stays in memory until the tab is closed. */
export const MAX_RUN = 50_000;

export const runOptionsSchema = z.strictObject({
  item: z.strictObject({ type: z.enum(['project', 'folder']), id: z.uuid() }),
  /** Which requests take part. They always run in the order of the sidebar. */
  requestIds: z.array(z.uuid()).min(1, 'Choose at least one request.').max(MAX_RUN),
  iterations: z.number().int().min(1).max(MAX_ITERATIONS),
  delayMs: z.number().int().min(0).max(3_600_000),
  stopOnFailure: z.boolean(),
  dataId: z.uuid().nullable(),
});
export type RunOptions = z.infer<typeof runOptionsSchema>;

export const runResultSchema = z.object({
  /** Counts from 0 over the whole run. */
  index: z.number().int(),
  /** Counts from 1. */
  iteration: z.number().int(),
  requestId: z.uuid(),
  name: z.string(),
  /** The folders it is in, below what was run. */
  path: z.array(z.string()),
  method: z.string(),
  url: z.string(),
  status: z.number().int().nullable(),
  statusText: z.string(),
  timeMs: z.number(),
  size: z.number().int().nullable(),
  /** Why there is no response. */
  error: z.string().nullable(),
  report: scriptReportSchema,
  isFailed: z.boolean(),
  /** Why it was not sent. A run only sends HTTP requests. */
  skipped: z.string().nullable(),
});
export type RunResult = z.infer<typeof runResultSchema>;

export const runStateSchema = z.enum(['running', 'done', 'stopped', 'failed']);
export type RunState = z.infer<typeof runStateSchema>;

export const dataPreviewSchema = z.object({
  dataId: z.uuid(),
  fileName: z.string(),
  columns: z.array(z.string()),
  rowCount: z.number().int(),
  /** The first rows, as text. */
  rows: z.array(z.array(z.string())),
});
export type DataPreview = z.infer<typeof dataPreviewSchema>;

export const runExportSchema = z.enum(['json', 'csv']);
export type RunExport = z.infer<typeof runExportSchema>;

export const countTests = (results: Iterable<Pick<RunResult, 'report'>>) => {
  const counts = { passed: 0, failed: 0, skipped: 0 };
  for (const { report } of results) for (const { status } of report.tests) counts[status] += 1;
  return counts;
};

interface Run {
  name: string;
  startedAt: number;
  state: RunState;
  results: readonly RunResult[];
}

export function writeResults({ name, startedAt, state, results }: Run, format: RunExport): string {
  if (format === 'csv') return writeCsv(results);
  const failed = results.filter((result) => result.isFailed).length;
  const skipped = results.filter((result) => result.skipped !== null).length;
  const run = {
    name,
    startedAt: new Date(startedAt).toISOString(),
    state,
    summary: {
      requests: results.length - skipped,
      failedRequests: failed,
      skippedRequests: skipped,
      tests: countTests(results),
    },
    results: results.map(({ index, isFailed, report, ...result }) => {
      void index;
      return { ...result, passed: !isFailed && result.skipped === null, ...report };
    }),
  };
  return `${JSON.stringify(run, null, 2)}\n`;
}

function writeCsv(results: readonly RunResult[]): string {
  const header = [
    ...['Iteration', 'Folder', 'Request', 'Method', 'URL', 'Status', 'Time (ms)', 'Size (bytes)'],
    ...['Result', 'Tests passed', 'Tests failed', 'Problems'],
  ];
  const rows = results.map((result) => {
    const { report, error } = result;
    const { passed, failed } = countTests([result]);
    const problems = [
      ...[error, result.skipped].filter((text) => text !== null),
      ...report.errors.map(({ source, message }) => `${source}: ${message}`),
      ...report.tests
        .filter((test) => test.status === 'failed')
        .map((test) => `${test.name}: ${test.message}`),
    ];
    return [
      ...[result.iteration, result.path.join(' / '), result.name, result.method, result.url],
      ...[result.status ?? '', Math.round(result.timeMs), result.size ?? ''],
      ...[
        result.skipped ? 'Skipped' : result.isFailed ? 'Failed' : 'Passed',
        passed,
        failed,
        problems.join('\n'),
      ],
    ];
  });
  return [header, ...rows].map((row) => `${row.map(cellOf).join(',')}\r\n`).join('');
}

function cellOf(value: string | number): string {
  if (typeof value === 'number') return String(value);
  // A spreadsheet would run text that starts like this as a formula.
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
