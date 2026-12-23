import { Tabs } from 'radix-ui';
import { useId } from 'react';
import type { RequestRecord } from '../../../../shared/records.ts';
import {
  MAX_ATTEMPTS,
  MAX_MESSAGE_MB,
  socketioVersionLabels,
  transportLabels,
  type ConnectionOf,
  type Retry,
} from '../../../../shared/realtime/request.ts';
import { MAX_TIMEOUT_MS, type RequestContent } from '../../../../shared/requests.ts';
import type { Tab } from '../../../../shared/tabs.ts';
import { editRequest } from '../../lib/actions.ts';
import { useTabMemory } from '../../lib/useTabMemory.ts';
import { projectOfTab } from '../../lib/variables.ts';
import { AuthEditor } from '../AuthEditor.tsx';
import { Autocomplete } from '../Autocomplete.tsx';
import {
  count,
  DescriptionField,
  enabled,
  HeadersTable,
  NumberSetting,
  ParamsPane,
  Toggle,
  VerifyTls,
  type Edit,
} from '../RequestEditor.tsx';
import { inputStyle, tabStyle } from '../ui.tsx';
import { AuthPayloadField } from './AuthPayloadField.tsx';
import { Composer } from './Composer.tsx';
import { EventList } from './EventList.tsx';

export function ConnectionEditor({
  tab,
  record,
  content,
}: {
  tab: Tab;
  record: RequestRecord | undefined;
  content: RequestContent;
}) {
  const tabId = tab.id;
  const [pane, setPane] = useTabMemory(`${tabId}:pane`, 'message');
  const { params, pathVariables, headers, auth, messages, listeners, connection } = content;
  if (connection.type === 'http') return null;
  const edit: Edit = (changes) => editRequest(tabId, changes);
  return (
    <Tabs.Root value={pane} onValueChange={setPane} className="flex h-full flex-col">
      <Tabs.List
        aria-label="Request parts"
        className="flex shrink-0 overflow-x-auto border-b border-line px-1"
      >
        <Tabs.Trigger value="message" className={tabStyle}>
          Message{count(messages.length)}
        </Tabs.Trigger>
        {connection.type === 'socketio' && (
          <Tabs.Trigger value="events" className={tabStyle}>
            Events{connection.allEvents ? '' : count(listeners.filter((l) => l.enabled).length)}
          </Tabs.Trigger>
        )}
        <Tabs.Trigger value="params" className={tabStyle}>
          Params{count(enabled(params) + pathVariables.length)}
        </Tabs.Trigger>
        <Tabs.Trigger value="auth" className={tabStyle}>
          Auth{auth.type === 'inherit' ? '' : ' •'}
        </Tabs.Trigger>
        <Tabs.Trigger value="headers" className={tabStyle}>
          Headers{count(enabled(headers))}
        </Tabs.Trigger>
        <Tabs.Trigger value="settings" className={tabStyle}>
          Settings
        </Tabs.Trigger>
        <Tabs.Trigger value="description" className={tabStyle}>
          Description{content.description ? ' •' : ''}
        </Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="message" className="min-h-0 flex-1">
        <Composer tabId={tabId} type={connection.type} messages={messages} />
      </Tabs.Content>
      {connection.type === 'socketio' && (
        <Tabs.Content value="events" className="min-h-0 flex-1 overflow-y-auto p-4">
          <EventList tabId={tabId} connection={connection} listeners={listeners} />
        </Tabs.Content>
      )}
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
        {connection.type === 'socketio' && connection.version !== 'v2' && (
          <AuthPayloadField
            value={connection.authPayload}
            saved={
              record?.connection.type === 'socketio' ? record.connection.authPayload : undefined
            }
            onChange={(authPayload) => edit({ connection: { ...connection, authPayload } })}
          />
        )}
        {connection.type === 'socketio' && connection.version === 'v2' && (
          <p className="mt-6 text-xs text-muted">
            Version 2 of Socket.IO has no auth payload. Its servers read params and headers.
          </p>
        )}
      </Tabs.Content>
      <Tabs.Content value="headers" className="min-h-0 flex-1 overflow-y-auto pb-4">
        <HeadersTable content={content} edit={edit} />
        <p className="px-2 pt-2 text-xs text-muted">
          Sent with the handshake. The app adds the headers that the connection needs itself.
          Changes apply from the next time you connect.
        </p>
      </Tabs.Content>
      <Tabs.Content value="settings" className="min-h-0 flex-1 overflow-y-auto p-4">
        {connection.type === 'websocket' && (
          <WebSocketSettings content={content} connection={connection} edit={edit} />
        )}
        {connection.type === 'socketio' && (
          <SocketIOSettings content={content} connection={connection} edit={edit} />
        )}
      </Tabs.Content>
      <Tabs.Content value="description" className="min-h-0 flex-1 p-2">
        <DescriptionField content={content} edit={edit} />
      </Tabs.Content>
    </Tabs.Root>
  );
}

function WebSocketSettings({
  content: { settings },
  connection,
  edit,
}: {
  content: RequestContent;
  connection: ConnectionOf<'websocket'>;
  edit: Edit;
}) {
  const change = (changes: Partial<typeof connection>) =>
    edit({ connection: { ...connection, ...changes } });
  return (
    <div className="flex max-w-lg flex-col gap-4">
      <TextSetting
        label="Subprotocols"
        help="Separated by commas. The server picks one of them."
        placeholder="graphql-transport-ws, chat.v1"
        value={connection.subprotocols}
        onChange={(subprotocols) => change({ subprotocols })}
      />
      <HandshakeTimeout settings={settings} edit={edit} />
      <NumberSetting
        label="Largest message in MB"
        help="A larger message from the server ends the connection."
        value={connection.maxMessageMb}
        min={1}
        max={MAX_MESSAGE_MB}
        isWhole
        onChange={(maxMessageMb) => change({ maxMessageMb })}
      />
      <NumberSetting
        label="Ping every … seconds"
        help="Keeps the connection open, and notices when the server is gone. 0 turns it off."
        value={connection.pingSeconds}
        max={3_600}
        isWhole
        onChange={(pingSeconds) => change({ pingSeconds })}
      />
      <RetrySettings retry={connection.retry} onChange={(retry) => change({ retry })} />
      <VerifyTls
        checked={settings.verifyTls}
        onChange={(verifyTls) => edit({ settings: { ...settings, verifyTls } })}
      />
      <p className="text-xs text-muted">Changes apply from the next time you connect.</p>
    </div>
  );
}

function HandshakeTimeout({
  settings,
  edit,
}: {
  settings: RequestContent['settings'];
  edit: Edit;
}) {
  return (
    <NumberSetting
      label="Handshake timeout in seconds"
      help="Stop if the server has not agreed after this long. 0 means wait forever."
      value={settings.timeoutMs / 1000}
      max={MAX_TIMEOUT_MS / 1000}
      onChange={(seconds) =>
        edit({ settings: { ...settings, timeoutMs: Math.round(seconds * 1000) } })
      }
    />
  );
}

function RetrySettings({ retry, onChange }: { retry: Retry; onChange: (retry: Retry) => void }) {
  return (
    <>
      <Toggle
        label="Reconnect"
        help="Connect again if the connection is lost, with longer and longer waits. Not after the server has refused it."
        checked={retry.enabled}
        onChange={(enabled) => onChange({ ...retry, enabled })}
      />
      {retry.enabled && (
        <NumberSetting
          label="Attempts"
          help="How often to try before giving up."
          value={retry.maxAttempts}
          min={1}
          max={MAX_ATTEMPTS}
          isWhole
          onChange={(maxAttempts) => onChange({ ...retry, maxAttempts })}
        />
      )}
    </>
  );
}

function SocketIOSettings({
  content: { settings },
  connection,
  edit,
}: {
  content: RequestContent;
  connection: ConnectionOf<'socketio'>;
  edit: Edit;
}) {
  const change = (changes: Partial<typeof connection>) =>
    edit({ connection: { ...connection, ...changes } });
  return (
    <div className="flex max-w-lg flex-col gap-4">
      <ChoiceSetting
        label="Client version"
        help="Version 4 also works with servers of version 3. Servers of version 2 need version 2."
        value={connection.version}
        choices={socketioVersionLabels}
        onChange={(version) => change({ version })}
      />
      <TextSetting
        label="Namespace"
        help="Empty means the path of the URL, or / if it has none."
        placeholder="/admin"
        value={connection.namespace}
        onChange={(namespace) => change({ namespace })}
      />
      <TextSetting
        label="Handshake path"
        help="Where the server answers Socket.IO. This is not the namespace."
        placeholder="/socket.io"
        value={connection.path}
        onChange={(path) => change({ path })}
      />
      <ChoiceSetting
        label="Transports"
        help="Polling works almost everywhere. WebSocket is quicker, but some proxies block it."
        value={connection.transports}
        choices={transportLabels}
        onChange={(transports) => change({ transports })}
      />
      <HandshakeTimeout settings={settings} edit={edit} />
      <RetrySettings retry={connection.retry} onChange={(retry) => change({ retry })} />
      <VerifyTls
        checked={settings.verifyTls}
        onChange={(verifyTls) => edit({ settings: { ...settings, verifyTls } })}
      />
      <p className="text-xs text-muted">Changes apply from the next time you connect.</p>
    </div>
  );
}

function TextSetting({
  label,
  help,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  help: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div>
      <label className="mb-1 block" htmlFor={id}>
        {label}
      </label>
      <Autocomplete
        id={id}
        aria-describedby={`${id}-help`}
        placeholder={placeholder}
        value={value}
        onValueChange={onChange}
        className={`${inputStyle} w-full font-mono text-xs`}
      />
      <p id={`${id}-help`} className="mt-1 text-xs text-muted">
        {help}
      </p>
    </div>
  );
}

function ChoiceSetting<T extends string>({
  label,
  help,
  value,
  choices,
  onChange,
}: {
  label: string;
  help: string;
  value: T;
  choices: Record<T, string>;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div>
      <label className="mb-1 block" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        aria-describedby={`${id}-help`}
        value={value}
        onChange={({ target }) => onChange(target.value as T)}
        className={inputStyle}
      >
        {(Object.entries(choices) as [T, string][]).map(([choice, text]) => (
          <option key={choice} value={choice}>
            {text}
          </option>
        ))}
      </select>
      <p id={`${id}-help`} className="mt-1 text-xs text-muted">
        {help}
      </p>
    </div>
  );
}
