import { z } from 'zod';
import { headerListSchema, recordRefSchema } from './records.ts';

export const scriptKindSchema = z.enum(['preRequest', 'test']);
export type ScriptKind = z.infer<typeof scriptKindSchema>;
export const scriptKindLabels: Record<ScriptKind, string> = {
  preRequest: 'Pre-request script',
  test: 'Test script',
};

/** How long one script may run, and how much memory it may use. */
export const SCRIPT_TIME_MS = 5_000;
export const SCRIPT_MEMORY_MB = 128;

export const testResultSchema = z.object({
  name: z.string(),
  status: z.enum(['passed', 'failed', 'skipped']),
  /** Why it failed. */
  message: z.string(),
});
export type TestResult = z.infer<typeof testResultSchema>;

export const logLineSchema = z.object({
  level: z.enum(['log', 'info', 'warn', 'error', 'debug']),
  text: z.string(),
});
export type LogLine = z.infer<typeof logLineSchema>;

const unsupported = [
  'pm.sendRequest',
  'pm.setNextRequest',
  'pm.execution',
  'pm.cookies',
  'pm.visualizer',
  'pm.vault',
  'pm.require',
  'postman.',
  'require(',
  'setTimeout(',
  'setInterval(',
  'CryptoJS',
  'cheerio',
  'responseBody',
  'responseCode',
  'tests[',
  'xml2Json(',
];

/** Names in a script that exist in Postman but not here. A guess, for the import report. */
export const unsupportedCalls = (source: string): string[] =>
  unsupported
    .filter((name) => {
      const at = source.indexOf(name);
      return at >= 0 && !/[\w$.]/.test(source[at - 1] ?? '');
    })
    .map((name) => name.replace(/[.([]$/, ''));

/** Scopes that a script can write to. */
export const writableScopeSchema = z.enum(['local', 'environment', 'project', 'global']);
export type WritableScope = z.infer<typeof writableScopeSchema>;

type Entries = readonly (readonly [string, string])[];

/** What a script gets to see. Everything goes in as JSON, so nothing of the app can be reached. */
export interface ScriptInput {
  kind: ScriptKind;
  source: string;
  info: {
    requestName: string;
    requestId: string | null;
    /** Counts from 0. */
    iteration: number;
    iterationCount: number;
  };
  environmentName: string | null;
  variables: {
    local: Entries;
    data: readonly (readonly [string, unknown])[];
    /** Null if there is none, so nothing can be saved there. */
    environment: Entries | null;
    project: Entries | null;
    global: Entries;
  };
  request: {
    method: string;
    url: string;
    headers: Entries;
    body:
      | { mode: 'none' | 'file' }
      | { mode: 'raw'; raw: string }
      | { mode: 'urlencoded' | 'formdata'; rows: Entries }
      | { mode: 'graphql'; query: string; variables: string };
  };
  response: {
    status: number;
    statusText: string;
    headers: Entries;
    timeMs: number;
    size: number;
    /** Null if it is too large for a script. */
    body: string | null;
  } | null;
}

/** What a script did. It comes out of the sandbox, so it is checked like any outside data. */
export const scriptOutputSchema = z.object({
  /** In the order they were made. A null value removes the variable. */
  changes: z
    .array(
      z.object({
        scope: writableScopeSchema,
        key: z.string().min(1).max(200),
        value: z.string().max(1_000_000).nullable(),
      }),
    )
    .max(10_000),
  /** Null if the script left it alone. */
  request: z
    .object({
      method: z.string().max(100),
      url: z.string().max(1_000_000),
      headers: headerListSchema,
      body: z
        .union([z.object({ raw: z.string() }), z.object({ urlencoded: headerListSchema })])
        .nullable(),
    })
    .nullable(),
  tests: z.array(testResultSchema).max(10_000),
  logs: z.array(logLineSchema).max(1_001),
  /** What stopped the script. */
  error: z.object({ message: z.string(), line: z.number().int().nullable() }).nullable(),
});
export type ScriptOutput = z.infer<typeof scriptOutputSchema>;

export const failedOutput = (message: string): ScriptOutput => ({
  ...{ changes: [], request: null, tests: [], logs: [] },
  error: { message, line: null },
});

/** Everything the scripts around one request said, with secrets hidden. */
export const scriptReportSchema = z.object({
  tests: z.array(testResultSchema.extend({ source: z.string() })),
  logs: z.array(logLineSchema.extend({ source: z.string() })),
  /** Scripts that stopped before their end. */
  errors: z.array(z.object({ source: z.string(), message: z.string() })),
});
export type ScriptReport = z.infer<typeof scriptReportSchema>;
export const emptyReport = (): ScriptReport => ({ tests: [], logs: [], errors: [] });

/** A script from someone else that the user has not allowed yet. */
export const scriptToApproveSchema = z.object({
  item: recordRefSchema.nullable(),
  name: z.string(),
  kind: scriptKindSchema,
  source: z.string(),
  /** What this computer ran here before, if anything. */
  previous: z.string().nullable(),
  /** The device that wrote it, or null if it came from a file. */
  author: z.string().nullable(),
});
export type ScriptToApprove = z.infer<typeof scriptToApproveSchema>;

export const snippets: Record<ScriptKind, readonly { label: string; code: string }[]> = {
  preRequest: [
    { label: 'Set an environment variable', code: "pm.environment.set('name', 'value');" },
    { label: 'Read a variable', code: "const value = pm.variables.get('name');" },
    {
      label: 'Set a header',
      code: "pm.request.headers.upsert({ key: 'X-Request-Id', value: pm.variables.replaceIn('{{$guid}}') });",
    },
    { label: 'Write to the console', code: 'console.log(pm.request.url.toString());' },
  ],
  test: [
    {
      label: 'Status is 200',
      code: "pm.test('Status is 200', () => {\n  pm.response.to.have.status(200);\n});",
    },
    {
      label: 'Check a JSON value',
      code: "pm.test('Has a name', () => {\n  const data = pm.response.json();\n  pm.expect(data.name).to.eql('value');\n});",
    },
    {
      label: 'Response is quick',
      code: "pm.test('Takes less than 500 ms', () => {\n  pm.expect(pm.response.responseTime).to.be.below(500);\n});",
    },
    {
      label: 'Check a header',
      code: "pm.test('Is JSON', () => {\n  pm.expect(pm.response.headers.get('Content-Type')).to.include('application/json');\n});",
    },
    {
      label: 'Save a value for later requests',
      code: "pm.environment.set('token', pm.response.json().token);",
    },
  ],
};
