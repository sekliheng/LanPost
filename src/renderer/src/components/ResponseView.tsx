import { AlertCircle, Search } from 'lucide-react';
import { Popover, Tabs } from 'radix-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatBytes, formatDuration } from '../../../shared/format.ts';
import { responseCookies } from '../../../shared/headers.ts';
import type { Exchange, Failure, SendResult } from '../../../shared/http.ts';
import type { HeaderList } from '../../../shared/records.ts';
import { countTests } from '../../../shared/runner.ts';
import type { ScriptReport } from '../../../shared/scripts.ts';
import type { RequestContent } from '../../../shared/requests.ts';
import { cancel, saveAsExample, saveResponseToFile } from '../lib/actions.ts';
import { prettify, readBody } from '../lib/body.ts';
import type { ResponseState } from '../stores/tabs.ts';
import { useUi } from '../stores/ui.ts';
import { CodeEditor, type EditorHandle } from './CodeEditor.tsx';
import { TestResults } from './TestResults.tsx';
import { Button, HttpStatus, Menu, tabStyle, Tooltip } from './ui.tsx';

export function ResponsePane({
  tabId,
  response,
}: {
  tabId: string;
  response: ResponseState | undefined;
}) {
  if (!response) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-muted">
        Send the request to see the response here.
      </div>
    );
  }
  if (response.status === 'sending') {
    return <Sending startedAt={response.startedAt} onCancel={() => cancel(tabId)} />;
  }
  const { result, request } = response;
  if (!result.outcome.ok) {
    return (
      <div className="h-full overflow-y-auto">
        <FailureView failure={result.outcome.failure} />
        <TestResults tests={result.report.tests} errors={[]} />
      </div>
    );
  }
  // The key starts each response with fresh view state.
  return (
    <Received key={result.outcome.response.id} tabId={tabId} result={result} request={request} />
  );
}

function Sending({ startedAt, onCancel }: { startedAt: number; onCancel: () => void }) {
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <p role="status" className="text-muted">
        Waiting for the response…
      </p>
      <p aria-hidden className="font-mono text-xs text-muted">
        {(Math.max(0, now - startedAt) / 1000).toFixed(1)} s
      </p>
      <Button onClick={onCancel}>Cancel</Button>
    </div>
  );
}

function FailureView({ failure: { kind, title, detail, hints } }: { failure: Failure }) {
  return (
    <div role="alert" className="p-6 select-text">
      <div className="mx-auto flex max-w-xl gap-3">
        <AlertCircle
          size={18}
          className={`mt-px shrink-0 ${kind === 'cancelled' ? 'text-muted' : 'text-danger'}`}
        />
        <div className="min-w-0">
          <h2 className="text-sm font-semibold break-words">{title}</h2>
          {hints.length > 0 && (
            <>
              <h3 className="mt-3 text-muted">What to try</h3>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                {hints.map((hint) => (
                  <li key={hint}>{hint}</li>
                ))}
              </ul>
            </>
          )}
          {detail && (
            <p className="mt-3 font-mono text-xs break-words text-muted">Details: {detail}</p>
          )}
          {kind !== 'cancelled' && kind !== 'input' && (
            <Button className="mt-4" onClick={() => useUi.setState({ isConsoleOpen: true })}>
              Open console
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Received({
  tabId,
  result,
  request,
}: {
  tabId: string;
  result: SendResult;
  request: RequestContent;
}) {
  if (!result.outcome.ok) return null;
  const { response } = result.outcome;
  const { id, status, statusText, headers, body, bodySize, transferSize, isPartial } = response;
  const sizeHelp =
    transferSize === bodySize
      ? 'Body size'
      : `Body size. ${formatBytes(transferSize)} were transferred, compressed.`;
  return (
    <ResponseTabs
      headers={headers}
      body={body}
      report={result.report}
      notice={
        isPartial ? (
          <>
            Showing the first {formatBytes(body.length)} of {formatBytes(bodySize)}.
            <Button className="h-6 px-2 text-xs" onClick={() => saveResponseToFile(id)}>
              Save all to file
            </Button>
          </>
        ) : undefined
      }
      isPartial={isPartial}
      summary={
        <>
          <HttpStatus
            {...{ status, text: statusText }}
            className="font-semibold"
            aria-label="Status"
          />
          <TimingButton result={result} />
          <Tooltip label={sizeHelp}>
            <span>{formatBytes(bodySize)}</span>
          </Tooltip>
          <Menu
            align="end"
            entries={[
              { label: 'Save to file…', run: () => saveResponseToFile(id) },
              {
                label: isPartial ? 'Too large for an example' : 'Save as example…',
                disabled: isPartial,
                run: () => saveAsExample(tabId, id, request, response),
              },
            ]}
          >
            <Button className="h-6 px-2 text-xs">Save response</Button>
          </Menu>
        </>
      }
    />
  );
}

/** Body, headers and cookies of a live response or a saved example. */
export function ResponseTabs({
  headers,
  body,
  summary,
  notice,
  isPartial = false,
  report,
}: {
  headers: HeaderList;
  body: Uint8Array;
  /** What the scripts did. Left out for a saved example. */
  report?: ScriptReport;
  summary: React.ReactNode;
  notice?: React.ReactNode;
  isPartial?: boolean;
}) {
  const tests = countTests(report ? [{ report }] : []);
  const testCount = tests.passed + tests.failed;
  const isBroken = tests.failed > 0 || (report?.errors.length ?? 0) > 0;
  const cookies = useMemo(() => responseCookies(headers), [headers]);
  return (
    <Tabs.Root defaultValue="body" className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 border-b border-line pr-2 pl-1">
        <Tabs.List aria-label="Response parts" className="flex">
          <Tabs.Trigger value="body" className={tabStyle}>
            Response
          </Tabs.Trigger>
          <Tabs.Trigger value="headers" className={tabStyle}>
            Headers ({headers.length})
          </Tabs.Trigger>
          <Tabs.Trigger value="cookies" className={tabStyle}>
            Cookies{cookies.length > 0 ? ` (${cookies.length})` : ''}
          </Tabs.Trigger>
          {report && (
            <Tabs.Trigger
              value="tests"
              className={tabStyle}
              aria-label={
                tests.failed > 0
                  ? `Tests (${tests.passed}/${testCount}), ${tests.failed} failed`
                  : undefined
              }
            >
              Tests
              {testCount > 0 && (
                <span className={tests.failed > 0 ? 'text-danger' : 'text-success'}>
                  {tests.failed > 0 && (
                    <AlertCircle size={12} aria-hidden className="ml-1 inline" />
                  )}
                  {` (${tests.passed}/${testCount})`}
                </span>
              )}
              {isBroken && tests.failed === 0 && (
                <span className="text-danger">
                  <AlertCircle size={12} aria-hidden className="mx-1 inline" />
                  (error)
                </span>
              )}
            </Tabs.Trigger>
          )}
        </Tabs.List>
        <div className="ml-auto flex items-center gap-3 text-xs">{summary}</div>
      </div>
      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-3 border-b border-line bg-panel px-3 py-1.5"
        >
          {notice}
        </div>
      )}
      <Tabs.Content value="body" className="flex min-h-0 flex-1 flex-col">
        <BodyView headers={headers} body={body} isPartial={isPartial} />
      </Tabs.Content>
      <Tabs.Content value="headers" className="min-h-0 flex-1 overflow-y-auto">
        <DataTable label="Response headers" columns={['Name', 'Value']} rows={headers} />
      </Tabs.Content>
      <Tabs.Content value="cookies" className="min-h-0 flex-1 overflow-auto">
        {cookies.length === 0 ? (
          <p className="p-6 text-center text-muted">The response set no cookies.</p>
        ) : (
          <DataTable
            label="Response cookies"
            columns={['Name', 'Value', 'Domain', 'Path', 'Expires', 'Flags']}
            rows={cookies.map((c) => [
              c.name,
              c.value,
              c.domain,
              c.path,
              c.expires,
              [
                c.httpOnly && 'HttpOnly',
                c.secure && 'Secure',
                c.sameSite && `SameSite=${c.sameSite}`,
              ]
                .filter(Boolean)
                .join(', '),
            ])}
          />
        )}
      </Tabs.Content>
      {report && (
        <Tabs.Content value="tests" className="min-h-0 flex-1 overflow-y-auto">
          <TestResults {...report} />
          {report.tests.length + report.errors.length === 0 && (
            <p className="p-6 text-center text-muted">
              No tests ran. Add some in the Scripts part of the request, its folder or its project.
            </p>
          )}
        </Tabs.Content>
      )}
    </Tabs.Root>
  );
}

function DataTable({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: readonly string[];
  rows: readonly (readonly string[])[];
}) {
  return (
    <table aria-label={label} className="w-full border-collapse text-left select-text">
      <thead className="text-xs text-muted">
        <tr>
          {columns.map((column) => (
            <th key={column} className="px-3 py-1.5 font-normal">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index} className="border-t border-line align-top">
            {row.map((text, column) => (
              <td
                key={column}
                className={`px-3 py-1 break-all ${column === 0 ? 'min-w-40 font-medium' : ''}`}
              >
                {text}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

type Mode = 'pretty' | 'raw' | 'preview';

function BodyView({
  headers,
  body,
  isPartial,
}: {
  headers: HeaderList;
  body: Uint8Array;
  isPartial: boolean;
}) {
  const readable = useMemo(() => readBody(body, headers), [body, headers]);
  const { kind, mimeType, text } = readable;
  const [mode, setMode] = useState<Mode>('pretty');
  // Cut-off data cannot be formatted, so it is shown as it came.
  const pretty = useMemo(
    () => (isPartial ? text : prettify(readable)),
    [isPartial, readable, text],
  );
  const editor = useRef<EditorHandle>(null);

  if (body.length === 0) {
    return <p className="p-6 text-center text-muted">The response has no body.</p>;
  }
  if (kind === 'image' && !isPartial) return <ImageView body={body} mimeType={mimeType} />;
  if (kind === 'binary' || kind === 'image') {
    return (
      <p className="p-6 text-center text-muted">
        This is binary data{mimeType && ` (${mimeType})`}. Save it to a file to open it.
      </p>
    );
  }

  const modes: [Mode, string][] = [
    ['pretty', 'Pretty'],
    ['raw', 'Raw'],
    ...(kind === 'html' ? ([['preview', 'Preview']] as [Mode, string][]) : []),
  ];
  const languages: Partial<Record<typeof kind, string>> = { text: 'plaintext', css: 'plaintext' };
  return (
    <>
      <div className="flex h-8 shrink-0 items-center gap-1 px-2">
        <div role="group" aria-label="Show body as" className="flex gap-1">
          {modes.map(([value, label]) => (
            <Button
              key={value}
              variant="quiet"
              aria-pressed={mode === value}
              className="h-6 px-2 text-xs"
              onClick={() => setMode(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        {mode !== 'preview' && (
          <Button
            variant="quiet"
            className="ml-auto h-6 px-2 text-xs"
            onClick={() => editor.current?.find()}
          >
            <Search size={12} /> Find
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 border-t border-line">
        {mode === 'preview' ? (
          <HtmlPreview html={text} />
        ) : (
          <CodeEditor
            key={mode}
            label="Response body"
            value={mode === 'pretty' ? pretty : text}
            language={mode === 'raw' ? 'plaintext' : (languages[kind] ?? kind)}
            handleRef={editor}
          />
        )}
      </div>
    </>
  );
}

/**
 * The empty sandbox blocks scripts, forms and access to the app. The frame also inherits
 * the app's content security policy, so it cannot load anything from the internet.
 */
function HtmlPreview({ html }: { html: string }) {
  return (
    <div className="flex h-full flex-col">
      <iframe
        title="Preview of the response"
        sandbox=""
        srcDoc={html}
        className="min-h-0 flex-1 bg-paper"
      />
      <p className="shrink-0 border-t border-line px-3 py-1 text-xs text-muted">
        Scripts, images and styles from other addresses are blocked in the preview.
      </p>
    </div>
  );
}

function ImageView({ body, mimeType }: { body: Uint8Array; mimeType: string }) {
  const [url, setUrl] = useState<string>();
  const [size, setSize] = useState('');
  useEffect(() => {
    const created = URL.createObjectURL(
      new Blob([body as Uint8Array<ArrayBuffer>], { type: mimeType }),
    );
    // eslint-disable-next-line react-hooks/set-state-in-effect -- The URL must be released again.
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [body, mimeType]);
  return (
    <div className="flex h-full flex-col items-center overflow-auto p-4">
      {url && (
        <img
          src={url}
          alt="Response"
          onLoad={({ currentTarget: image }) =>
            setSize(`${image.naturalWidth} × ${image.naturalHeight}`)
          }
          onError={() => setSize('This image could not be shown.')}
          className="max-w-full"
        />
      )}
      <p className="mt-2 text-xs text-muted">
        {mimeType} {size}
      </p>
    </div>
  );
}

const steps = [
  ['dns', 'DNS lookup'],
  ['connect', 'Connect'],
  ['tls', 'TLS handshake'],
  ['wait', 'Waiting for server'],
  ['download', 'Download'],
] as const;

function TimingButton({ result }: { result: SendResult }) {
  const { timing, exchanges } = result;
  return (
    <Popover.Root>
      <Popover.Trigger className="rounded px-1 underline decoration-dotted underline-offset-2 hover:bg-raised">
        {formatDuration(timing.total)}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          aria-label="Timing"
          className="z-50 max-h-80 w-80 overflow-y-auto rounded-md border border-line bg-float p-3 text-xs shadow-lg"
        >
          {exchanges.map((exchange, index) => (
            <TimingSteps key={index} exchange={exchange} isOnly={exchanges.length === 1} />
          ))}
          <p className="flex justify-between font-semibold">
            <span>Total</span>
            <span>{formatDuration(timing.total)}</span>
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function TimingSteps({ exchange, isOnly }: { exchange: Exchange; isOnly: boolean }) {
  const { timing, url, status } = exchange;
  return (
    <section className="mb-3">
      {!isOnly && (
        <h4 className="mb-1 truncate font-medium">
          {status} {url}
        </h4>
      )}
      {steps.map(([key, label]) => {
        const time = timing[key];
        if (time === null) return null;
        return (
          <div key={key} className="grid grid-cols-[7.5rem_1fr_4rem] items-center gap-2 py-0.5">
            <span className="text-muted">{label}</span>
            <span className="h-1.5 rounded bg-raised">
              <span
                className="block h-full rounded bg-info"
                style={{ width: `${Math.min(100, (time / Math.max(timing.total, 0.01)) * 100)}%` }}
              />
            </span>
            <span className="text-right">{formatDuration(time)}</span>
          </div>
        );
      })}
    </section>
  );
}
