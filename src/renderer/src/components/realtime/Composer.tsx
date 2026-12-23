import { MoreHorizontal } from 'lucide-react';
import type { Phase } from '../../../../shared/realtime/connection.ts';
import {
  describeMessage,
  emptyOutgoing,
  type Connection,
  type Payload,
  type SavedMessage,
} from '../../../../shared/realtime/request.ts';
import {
  deleteMessage,
  editMessage,
  keepMessage,
  renameMessage,
  replaceMessage,
  sendMessage,
  shortcutText,
} from '../../lib/actions.ts';
import { compose, useComposers } from '../../stores/connections.ts';
import { Button, Menu, Tooltip } from '../ui.tsx';
import { usePhase } from './ConnectionBar.tsx';
import { EventComposer } from './EventComposer.tsx';
import { TopicComposer } from './TopicComposer.tsx';
import { PayloadEditor, PayloadFormat } from './PayloadEditor.tsx';

const whyNot: Record<Exclude<Phase, 'connected'>, string> = {
  disconnected: 'Connect to send messages.',
  error: 'Connect to send messages.',
  connecting: 'Wait until it is connected.',
  reconnecting: 'Wait until it is connected again.',
  disconnecting: 'The connection is being closed.',
};

export function Composer({
  tabId,
  connection,
  messages,
}: {
  tabId: string;
  connection: Exclude<Connection, { type: 'http' }>;
  messages: readonly SavedMessage[];
}) {
  const message = useComposers((s) => s[tabId]) ?? emptyOutgoing[connection.type];
  const phase = usePhase(tabId);
  const isConnected = phase === 'connected';
  const reasonId = `${tabId}-why-not`;
  const actions = (
    <>
      <Button variant="quiet" className="h-6 px-2 text-xs" onClick={() => keepMessage(tabId)}>
        Save message…
      </Button>
      <div className="ml-auto flex items-center gap-2">
        {phase !== 'connected' && (
          <span id={reasonId} className="text-xs text-muted">
            {whyNot[phase]}
          </span>
        )}
        <Tooltip label={`Send (${shortcutText('send')})`}>
          <Button
            variant="primary"
            className="h-6 text-xs"
            disabled={!isConnected}
            {...(!isConnected && { 'aria-describedby': reasonId })}
            onClick={() => sendMessage(tabId)}
          >
            Send
          </Button>
        </Tooltip>
      </div>
    </>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      {messages.length > 0 && (
        <SavedMessages tabId={tabId} messages={messages} isConnected={isConnected} />
      )}
      {message.type === 'socketio' && (
        <EventComposer tabId={tabId} message={message} actions={actions} />
      )}
      {message.type === 'mqtt' && (
        <TopicComposer
          {...{ tabId, message, actions }}
          hasProperties={connection.type === 'mqtt' && connection.version === '5.0'}
        />
      )}
      {message.type === 'websocket' && (
        <TextComposer tabId={tabId} payload={message.payload} actions={actions} />
      )}
    </div>
  );
}

function TextComposer({
  tabId,
  payload,
  actions,
}: {
  tabId: string;
  payload: Payload;
  actions: React.ReactNode;
}) {
  const change = (next: Payload) => compose(tabId, { type: 'websocket', payload: next });
  return (
    <>
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 px-2 py-1">
        <PayloadFormat label="Message" payload={payload} onChange={change} />
        {actions}
      </div>
      <PayloadEditor label="Message" payload={payload} onChange={change} />
    </>
  );
}

function SavedMessages({
  tabId,
  messages,
  isConnected,
}: {
  tabId: string;
  messages: readonly SavedMessage[];
  isConnected: boolean;
}) {
  return (
    <section
      aria-label="Saved messages"
      className="max-h-[40%] shrink-0 overflow-y-auto border-b border-line py-1"
    >
      <ul>
        {messages.map((message) => (
          <li key={message.id} className="flex h-7 items-center gap-2 pr-2 pl-3 hover:bg-raised">
            <button
              type="button"
              title={`Edit “${message.name}”`}
              onClick={() => editMessage(tabId, message)}
              className="flex min-w-0 flex-1 items-baseline gap-2 text-left"
            >
              <span className="max-w-[50%] shrink-0 truncate font-medium">{message.name}</span>
              <span className="min-w-0 truncate font-mono text-xs text-muted">
                {describeMessage(message).slice(0, 200)}
              </span>
            </button>
            <Button
              className="h-5 px-2 text-xs"
              disabled={!isConnected}
              aria-label={`Send ${message.name}`}
              onClick={() => sendMessage(tabId, message)}
            >
              Send
            </Button>
            <Menu
              align="end"
              entries={[
                { label: 'Edit', run: () => editMessage(tabId, message) },
                {
                  label: 'Replace with the message below',
                  run: () => replaceMessage(tabId, message),
                },
                { label: 'Rename…', run: () => renameMessage(tabId, message) },
                'line',
                { label: 'Delete', danger: true, run: () => deleteMessage(tabId, message) },
              ]}
            >
              <button
                type="button"
                aria-label={`Actions for ${message.name}`}
                className="flex size-5 items-center justify-center rounded text-muted hover:text-ink"
              >
                <MoreHorizontal size={14} />
              </button>
            </Menu>
          </li>
        ))}
      </ul>
    </section>
  );
}
