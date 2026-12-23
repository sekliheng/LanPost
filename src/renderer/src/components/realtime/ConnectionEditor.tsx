import { Tabs } from 'radix-ui';
import type { RequestRecord } from '../../../../shared/records.ts';
import {
  MAX_ATTEMPTS,
  MAX_MESSAGE_MB,
  type Connection,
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
import { Composer } from './Composer.tsx';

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
  const { params, pathVariables, headers, auth, messages, connection } = content;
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
        <Composer tabId={tabId} messages={messages} />
      </Tabs.Content>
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
          Sent with the handshake. The app adds the headers that a WebSocket needs itself. Changes
          apply from the next time you connect.
        </p>
      </Tabs.Content>
      <Tabs.Content value="settings" className="min-h-0 flex-1 overflow-y-auto p-4">
        {connection.type === 'websocket' && (
          <WebSocketSettings content={content} connection={connection} edit={edit} />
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
  connection: Extract<Connection, { type: 'websocket' }>;
  edit: Edit;
}) {
  const { retry } = connection;
  const change = (changes: Partial<typeof connection>) =>
    edit({ connection: { ...connection, ...changes } });
  return (
    <div className="flex max-w-lg flex-col gap-4">
      <div>
        <label className="mb-1 block" htmlFor="subprotocols">
          Subprotocols
        </label>
        <Autocomplete
          id="subprotocols"
          aria-describedby="subprotocols-help"
          placeholder="graphql-transport-ws, chat.v1"
          value={connection.subprotocols}
          onValueChange={(subprotocols) => change({ subprotocols })}
          className={`${inputStyle} w-full font-mono text-xs`}
        />
        <p id="subprotocols-help" className="mt-1 text-xs text-muted">
          Separated by commas. The server picks one of them.
        </p>
      </div>
      <NumberSetting
        label="Handshake timeout in seconds"
        help="Stop if the server has not agreed after this long. 0 means wait forever."
        value={settings.timeoutMs / 1000}
        max={MAX_TIMEOUT_MS / 1000}
        onChange={(seconds) =>
          edit({ settings: { ...settings, timeoutMs: Math.round(seconds * 1000) } })
        }
      />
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
      <Toggle
        label="Reconnect"
        help="Connect again if the connection is lost, with longer and longer waits. Not after the server has refused it."
        checked={retry.enabled}
        onChange={(isOn) => change({ retry: { ...retry, enabled: isOn } })}
      />
      {retry.enabled && (
        <NumberSetting
          label="Attempts"
          help="How often to try before giving up."
          value={retry.maxAttempts}
          min={1}
          max={MAX_ATTEMPTS}
          isWhole
          onChange={(maxAttempts) => change({ retry: { ...retry, maxAttempts } })}
        />
      )}
      <VerifyTls
        checked={settings.verifyTls}
        onChange={(verifyTls) => edit({ settings: { ...settings, verifyTls } })}
      />
      <p className="text-xs text-muted">Changes apply from the next time you connect.</p>
    </div>
  );
}
