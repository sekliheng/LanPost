import { Code } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { useId } from 'react';
import { commonHeaders, commonHeaderValues } from '../../../shared/headers.ts';
import {
  MAX_TIMEOUT_MS,
  newRow,
  type Body,
  type BodyType,
  type RawLanguage,
  type RequestContent,
} from '../../../shared/requests.ts';
import { paramsFromUrl, pathVariablesFromUrl, urlWithParams } from '../../../shared/url.ts';
import { isCurl } from '../../../shared/transfer/curl.ts';
import { formatJson, isJson } from '../../../shared/format.ts';
import type { RequestRecord } from '../../../shared/records.ts';
import type { Tab } from '../../../shared/tabs.ts';
import { cancel, editRequest, pasteCurl, saveTab, send, shortcutText } from '../lib/actions.ts';
import { openDialog } from '../stores/ui.ts';
import { useTabMemory } from '../lib/useTabMemory.ts';
import { projectOfTab } from '../lib/variables.ts';
import { AuthEditor } from './AuthEditor.tsx';
import { Autocomplete } from './Autocomplete.tsx';
import { CodeEditor } from './CodeEditor.tsx';
import { FileField } from './FileField.tsx';
import { ScriptsEditor } from './ScriptsEditor.tsx';
import { FormTable, KeyValueTable } from './KeyValueTable.tsx';
import { Button, Checkbox, inputStyle, methodColor, tabStyle, Tooltip } from './ui.tsx';

const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export type Edit = (changes: Partial<RequestContent>) => void;

export function UrlBar({
  tabId,
  content,
  isSending,
  canSave,
  isCopy,
}: {
  tabId: string;
  content: RequestContent;
  isSending: boolean;
  canSave: boolean;
  /** It belongs to someone else, so only a copy can be saved. */
  isCopy: boolean;
}) {
  const { method } = content;
  const edit: Edit = (changes) => editRequest(tabId, changes);
  return (
    <form
      className="flex shrink-0 gap-2 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        send(tabId);
      }}
    >
      <div className="flex min-w-0 flex-1">
        <Autocomplete
          aria-label="Method"
          title="Choose a method, or type your own"
          value={method}
          onValueChange={(value) => edit({ method: value.toUpperCase() })}
          suggestions={methods}
          showAll
          boxClassName="w-24 shrink-0"
          className={`${inputStyle} h-8 rounded-r-none border-r-0 font-semibold ${methodColor(method)}`}
        />
        <UrlField
          placeholder="Enter a URL, such as localhost:3000/users/:id"
          content={content}
          edit={edit}
          onPaste={(event) => {
            const text = event.clipboardData.getData('text');
            if (!isCurl(text)) return;
            event.preventDefault();
            pasteCurl(tabId, text);
          }}
        />
      </div>
      {isSending ? (
        <Button className="h-8 w-20 justify-center" onClick={() => cancel(tabId)}>
          Cancel
        </Button>
      ) : (
        <Tooltip label={`Send (${shortcutText('send')})`}>
          <Button type="submit" variant="primary" className="h-8 w-20 justify-center">
            Send
          </Button>
        </Tooltip>
      )}
      <SaveButton {...{ tabId, canSave, isCopy }} />
      <Tooltip label="Show as code">
        <Button
          className="h-8 px-2"
          aria-label="Show as code"
          onClick={() => openDialog({ kind: 'code', tabId })}
        >
          <Code size={15} />
        </Button>
      </Tooltip>
    </form>
  );
}

/** The URL, with the tables for params and path variables kept in step. */
export function UrlField({
  content: { url, params, pathVariables },
  edit,
  ...props
}: Pick<React.ComponentProps<typeof Autocomplete>, 'placeholder' | 'onPaste'> & {
  content: RequestContent;
  edit: Edit;
}) {
  return (
    <Autocomplete
      aria-label="URL"
      value={url}
      onValueChange={(next) => {
        edit({
          url: next,
          params: paramsFromUrl(next, params),
          pathVariables: pathVariablesFromUrl(next, pathVariables),
        });
      }}
      boxClassName="flex-1"
      className={`${inputStyle} h-8 rounded-l-none font-mono text-xs`}
      {...props}
    />
  );
}

export const SaveButton = ({
  tabId,
  canSave,
  isCopy,
}: {
  tabId: string;
  canSave: boolean;
  isCopy: boolean;
}) => (
  <Tooltip label={`Save (${shortcutText('save')})`}>
    <Button className="h-8" disabled={!canSave} onClick={() => saveTab(tabId)}>
      {isCopy ? 'Save a copy…' : 'Save'}
    </Button>
  </Tooltip>
);

export function RequestEditor({
  tab,
  record,
  content,
}: {
  tab: Tab;
  record: RequestRecord | undefined;
  content: RequestContent;
}) {
  const tabId = tab.id;
  const [pane, setPane] = useTabMemory(
    `${tabId}:pane`,
    content.body.type === 'none' ? 'params' : 'body',
  );
  const { params, pathVariables, headers, body, auth } = content;
  const { preRequestScript, testScript } = content;
  const edit: Edit = (changes) => editRequest(tabId, changes);

  return (
    <Tabs.Root value={pane} onValueChange={setPane} className="flex h-full flex-col">
      <Tabs.List
        aria-label="Request parts"
        className="flex shrink-0 overflow-x-auto border-b border-line px-1"
      >
        <Tabs.Trigger value="params" className={tabStyle}>
          Params{count(enabled(params) + pathVariables.length)}
        </Tabs.Trigger>
        <Tabs.Trigger value="auth" className={tabStyle}>
          Auth{auth.type === 'inherit' ? '' : ' •'}
        </Tabs.Trigger>
        <Tabs.Trigger value="headers" className={tabStyle}>
          Headers{count(enabled(headers))}
        </Tabs.Trigger>
        <Tabs.Trigger value="body" className={tabStyle}>
          Body{body.type === 'none' ? '' : ' •'}
        </Tabs.Trigger>
        <Tabs.Trigger value="scripts" className={tabStyle}>
          Scripts{preRequestScript.trim() || testScript.trim() ? ' •' : ''}
        </Tabs.Trigger>
        <Tabs.Trigger value="settings" className={tabStyle}>
          Settings
        </Tabs.Trigger>
        <Tabs.Trigger value="description" className={tabStyle}>
          Description{content.description ? ' •' : ''}
        </Tabs.Trigger>
      </Tabs.List>

      <Tabs.Content value="params" className="min-h-0 flex-1 overflow-y-auto pb-4">
        <ParamsPane content={content} edit={edit} />
      </Tabs.Content>
      <Tabs.Content value="auth" className="min-h-0 flex-1 overflow-y-auto p-4">
        <AuthEditor
          auth={auth}
          saved={record?.auth}
          onChange={(next) => edit({ auth: next })}
          place={{ projectId: projectOfTab(tab), folderId: record?.folderId ?? null }}
          verifyTls={content.settings.verifyTls}
        />
      </Tabs.Content>
      <Tabs.Content value="headers" className="min-h-0 flex-1 overflow-y-auto pb-4">
        <HeadersTable content={content} edit={edit} />
        <p className="px-2 pt-2 text-xs text-muted">
          Host, User-Agent, Accept, Accept-Encoding, Content-Type and Content-Length are added when
          needed. Set one here to replace it. The console shows exactly what was sent.
        </p>
      </Tabs.Content>
      <Tabs.Content value="body" className="flex min-h-0 flex-1 flex-col">
        <BodyEditor tabId={tabId} body={body} onChange={(next) => edit({ body: next })} />
      </Tabs.Content>
      <Tabs.Content value="scripts" className="flex min-h-0 flex-1 flex-col">
        <ScriptsEditor
          memoryKey={`${tabId}:script`}
          scripts={{ preRequestScript, testScript }}
          onChange={edit}
        />
      </Tabs.Content>
      <Tabs.Content value="settings" className="min-h-0 flex-1 overflow-y-auto p-4">
        <SettingsEditor content={content} edit={edit} />
      </Tabs.Content>
      <Tabs.Content value="description" className="min-h-0 flex-1 p-2">
        <DescriptionField content={content} edit={edit} />
      </Tabs.Content>
    </Tabs.Root>
  );
}

export const count = (used: number) => (used > 0 ? ` (${used})` : '');
export const enabled = (rows: readonly { enabled: boolean }[]) =>
  rows.filter((row) => row.enabled).length;

export const ParamsPane = ({ content, edit }: { content: RequestContent; edit: Edit }) => (
  <>
    <KeyValueTable
      title="Query params"
      noun="param"
      rows={content.params}
      onChange={(rows) => edit({ params: rows, url: urlWithParams(content.url, rows) })}
    />
    {content.pathVariables.length > 0 && <PathVariables content={content} edit={edit} />}
  </>
);

export const HeadersTable = ({ content, edit }: { content: RequestContent; edit: Edit }) => (
  <KeyValueTable
    title="Headers"
    noun="header"
    rows={content.headers}
    onChange={(rows) => edit({ headers: rows })}
    keySuggestions={commonHeaders}
    valueSuggestions={(key) => commonHeaderValues[key.trim().toLowerCase()] ?? []}
  />
);

export const DescriptionField = ({ content, edit }: { content: RequestContent; edit: Edit }) => (
  <textarea
    aria-label="Description"
    placeholder="What this request is for"
    value={content.description}
    onChange={(event) => edit({ description: event.target.value })}
    className="h-full w-full resize-none rounded border border-line bg-canvas p-2 select-text"
  />
);

function PathVariables({ content, edit }: { content: RequestContent; edit: Edit }) {
  const { pathVariables } = content;
  const change = (key: string, changes: { value?: string; description?: string }) =>
    edit({ pathVariables: pathVariables.map((v) => (v.key === key ? { ...v, ...changes } : v)) });
  const field = 'h-7 w-full bg-transparent px-2 select-text';
  return (
    <section aria-label="Path variables" className="mt-3">
      <h3 className="flex h-8 items-center px-2 text-xs font-semibold text-muted">
        Path variables
      </h3>
      <table className="w-full table-fixed border-collapse">
        <tbody>
          {pathVariables.map(({ key, value, description }) => (
            <tr key={key} className="border-y border-line">
              <th className="w-1/4 truncate px-2 text-left font-normal">:{key}</th>
              <td className="border-x border-line">
                <Autocomplete
                  aria-label={`Value of ${key}`}
                  placeholder="Value"
                  value={value}
                  onValueChange={(next) => change(key, { value: next })}
                  className={field}
                />
              </td>
              <td className="w-1/3">
                <input
                  aria-label={`Description of ${key}`}
                  placeholder="Description"
                  value={description}
                  onChange={(event) => change(key, { description: event.target.value })}
                  className={field}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

const bodyTypes: [BodyType, string][] = [
  ['none', 'None'],
  ['form-data', 'Form data'],
  ['urlencoded', 'URL-encoded'],
  ['raw', 'Raw'],
  ['binary', 'File'],
  ['graphql', 'GraphQL'],
];
const rawLanguages: [RawLanguage, string, string][] = [
  ['json', 'JSON', 'json'],
  ['xml', 'XML', 'xml'],
  ['html', 'HTML', 'html'],
  ['text', 'Text', 'plaintext'],
  ['javascript', 'JavaScript', 'javascript'],
];

const emptyBodies: { [T in BodyType]: Extract<Body, { type: T }> } = {
  none: { type: 'none' },
  'form-data': { type: 'form-data', rows: [] },
  urlencoded: { type: 'urlencoded', rows: [] },
  raw: { type: 'raw', language: 'json', text: '' },
  binary: { type: 'binary', file: null },
  graphql: { type: 'graphql', query: '', variables: '' },
};

/** Keeps rows when changing between the two form types. */
function convertBody(body: Body, type: BodyType): Body {
  if (type === 'urlencoded' && body.type === 'form-data') {
    const rows = body.rows.map((row) => ({
      ...newRow(row.key, row.value),
      enabled: row.enabled,
      description: row.description,
    }));
    return { type, rows };
  }
  if (type === 'form-data' && body.type === 'urlencoded') {
    return { type, rows: body.rows.map((row) => ({ ...row, kind: 'text', file: null })) };
  }
  return emptyBodies[type];
}

function BodyEditor({
  tabId,
  body,
  onChange,
}: {
  tabId: string;
  body: Body;
  onChange: (body: Body) => void;
}) {
  // Bodies of other types are remembered, so trying another type does not lose any text.
  const [others, setOthers] = useTabMemory<Partial<Record<BodyType, Body>>>(`${tabId}:bodies`, {});
  const choose = (type: BodyType) => {
    if (type === body.type) return;
    setOthers({ ...others, [body.type]: body });
    onChange(others[type] ?? convertBody(body, type));
  };
  return (
    <>
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-3 px-3">
        <div role="radiogroup" aria-label="Body type" className="flex flex-wrap gap-x-3">
          {bodyTypes.map(([type, label]) => (
            <label key={type} className="flex h-7 items-center gap-1.5">
              <input
                type="radio"
                name="body-type"
                checked={body.type === type}
                onChange={() => choose(type)}
                className="accent-accent"
              />
              {label}
            </label>
          ))}
        </div>
        {body.type === 'raw' && (
          <>
            <select
              aria-label="Body language"
              value={body.language}
              onChange={(event) => {
                const found = rawLanguages.find(([id]) => id === event.target.value);
                if (found) onChange({ ...body, language: found[0] });
              }}
              className={`${inputStyle} h-6 px-1 text-xs`}
            >
              {rawLanguages.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            {body.language === 'json' && (
              <Button
                variant="quiet"
                className="h-6 px-2 text-xs"
                disabled={!isJson(body.text)}
                onClick={() => onChange({ ...body, text: formatJson(body.text) })}
              >
                Format
              </Button>
            )}
          </>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto border-t border-line">
        <BodyFields body={body} onChange={onChange} />
      </div>
    </>
  );
}

function BodyFields({ body, onChange }: { body: Body; onChange: (body: Body) => void }) {
  switch (body.type) {
    case 'none':
      return <p className="p-6 text-center text-muted">This request has no body.</p>;
    case 'form-data':
      return <FormTable rows={body.rows} onChange={(rows) => onChange({ ...body, rows })} />;
    case 'urlencoded':
      return (
        <KeyValueTable
          title="Fields"
          noun="field"
          rows={body.rows}
          onChange={(rows) => onChange({ ...body, rows })}
        />
      );
    case 'raw':
      return (
        <CodeEditor
          label="Request body"
          value={body.text}
          marksVariables
          language={rawLanguages.find(([id]) => id === body.language)?.[2] ?? 'plaintext'}
          onChange={(text) => onChange({ ...body, text })}
        />
      );
    case 'binary':
      return (
        <div className="flex p-3">
          <FileField
            label="the body"
            file={body.file}
            onChange={(file) => onChange({ ...body, file })}
          />
        </div>
      );
    case 'graphql':
      return (
        <div className="grid h-full grid-cols-2 divide-x divide-line">
          <CodeEditor
            label="GraphQL query"
            placeholder="Query"
            value={body.query}
            marksVariables
            language="graphql"
            onChange={(query) => onChange({ ...body, query })}
          />
          <CodeEditor
            label="GraphQL variables"
            placeholder="Variables, as JSON"
            marksVariables
            value={body.variables}
            language="json"
            onChange={(variables) => onChange({ ...body, variables })}
          />
        </div>
      );
  }
}

function SettingsEditor({ content, edit }: { content: RequestContent; edit: Edit }) {
  const { settings } = content;
  const change = (changes: Partial<typeof settings>) =>
    edit({ settings: { ...settings, ...changes } });
  return (
    <div className="flex max-w-lg flex-col gap-4">
      <NumberSetting
        label="Timeout in seconds"
        help="Stop after hearing nothing from the server for this long. 0 means wait forever."
        value={settings.timeoutMs / 1000}
        max={MAX_TIMEOUT_MS / 1000}
        onChange={(seconds) => change({ timeoutMs: Math.round(seconds * 1000) })}
      />
      <Toggle
        label="Follow redirects"
        help="Go on to the new address when the server answers with one, up to 10 times."
        checked={settings.followRedirects}
        onChange={(followRedirects) => change({ followRedirects })}
      />
      <VerifyTls checked={settings.verifyTls} onChange={(verifyTls) => change({ verifyTls })} />
    </div>
  );
}

export const VerifyTls = (props: { checked: boolean; onChange: (checked: boolean) => void }) => (
  <Toggle
    label="Verify TLS certificate"
    help="Turn this off only for servers you trust. Others on the network could then read or change the traffic."
    {...props}
  />
);

export function NumberSetting({
  label,
  help,
  value,
  onChange,
  min = 0,
  max,
  isWhole = false,
}: {
  label: string;
  help: string;
  value: number;
  /** Only called with a number that is allowed. */
  onChange: (value: number) => void;
  min?: number;
  max: number;
  isWhole?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <div className="flex-1">
        <label htmlFor={id}>{label}</label>
        <p id={`${id}-help`} className="text-xs text-muted">
          {help}
        </p>
      </div>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={isWhole ? 1 : 'any'}
        aria-describedby={`${id}-help`}
        value={value}
        onChange={(event) => {
          const next = event.target.valueAsNumber;
          if (next >= min && (!isWhole || Number.isInteger(next))) onChange(Math.min(next, max));
        }}
        className={`${inputStyle} w-24`}
      />
    </div>
  );
}

export function Toggle({
  label,
  help,
  checked,
  onChange,
}: {
  label: string;
  help: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-3">
      <span className="flex-1">
        {label}
        <span className="block text-xs text-muted">{help}</span>
      </span>
      <Checkbox label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
