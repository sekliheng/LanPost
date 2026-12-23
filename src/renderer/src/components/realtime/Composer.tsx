import { MoreHorizontal } from 'lucide-react';
import { formatJson, isJson } from '../../../../shared/format.ts';
import type { Phase } from '../../../../shared/realtime/connection.ts';
import {
  describePayload,
  formatLabels,
  payloadSchema,
  type Payload,
  type SavedMessage,
} from '../../../../shared/realtime/request.ts';
import { variablePattern } from '../../../../shared/variables.ts';
import {
  deleteMessage,
  editMessage,
  keepMessage,
  renameMessage,
  replaceMessage,
  sendMessage,
  shortcutText,
} from '../../lib/actions.ts';
import { compose, emptyPayload, useComposers } from '../../stores/connections.ts';
import { CodeEditor } from '../CodeEditor.tsx';
import { FileField } from '../FileField.tsx';
import { Button, inputStyle, Menu, Tooltip } from '../ui.tsx';
import { usePhase } from './ConnectionBar.tsx';

const formats = Object.entries(formatLabels);

/** Keeps the text when only its meaning changes. */
function withFormat(payload: Payload, format: string): Payload {
  if (format === 'file') return { format, file: null };
  const text = payload.format === 'file' ? '' : payload.text;
  return payloadSchema.parse({ format, text });
}

/** What is wrong with JSON. Variables stand for a value that is not known yet. */
function problemWith(payload: Payload): string | undefined {
  if (payload.format !== 'json' || payload.text.trim() === '') return undefined;
  try {
    JSON.parse(payload.text.replace(variablePattern, '0'));
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

const whyNot: Record<Exclude<Phase, 'connected'>, string> = {
  disconnected: 'Connect to send messages.',
  error: 'Connect to send messages.',
  connecting: 'Wait until it is connected.',
  reconnecting: 'Wait until it is connected again.',
  disconnecting: 'The connection is being closed.',
};

export function Composer({
  tabId,
  messages,
}: {
  tabId: string;
  messages: readonly SavedMessage[];
}) {
  const payload = useComposers((s) => s[tabId]) ?? emptyPayload;
  const phase = usePhase(tabId);
  const isConnected = phase === 'connected';
  const problem = problemWith(payload);
  const reasonId = `${tabId}-why-not`;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {messages.length > 0 && (
        <SavedMessages tabId={tabId} messages={messages} isConnected={isConnected} />
      )}
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 px-2 py-1">
        <select
          aria-label="Message format"
          value={payload.format}
          onChange={(event) => compose(tabId, withFormat(payload, event.target.value))}
          className={`${inputStyle} h-6 px-1 text-xs`}
        >
          {formats.map(([format, label]) => (
            <option key={format} value={format}>
              {label}
            </option>
          ))}
        </select>
        {payload.format === 'json' && (
          <Button
            variant="quiet"
            className="h-6 px-2 text-xs"
            disabled={!isJson(payload.text)}
            onClick={() => compose(tabId, { ...payload, text: formatJson(payload.text) })}
          >
            Format
          </Button>
        )}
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
      </div>
      {problem && (
        <p
          role="status"
          className="shrink-0 truncate px-3 pb-1 text-xs text-danger"
          title={problem}
        >
          Not valid JSON: {problem}
        </p>
      )}
      <div className="min-h-24 flex-1 border-t border-line">
        {payload.format === 'file' ? (
          <div className="flex p-3">
            <FileField
              label="the message"
              file={payload.file}
              onChange={(file) => compose(tabId, { ...payload, file })}
            />
          </div>
        ) : (
          <CodeEditor
            label="Message"
            placeholder={`Message. It can use {{variables}}.`}
            value={payload.text}
            marksVariables
            language={payload.format === 'json' ? 'json' : 'plaintext'}
            onChange={(text) => compose(tabId, { ...payload, text })}
          />
        )}
      </div>
    </div>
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
          <li key={message.id} className="flex h-7 items-center gap-2 pr-2 pl-3 hover:bg-hover">
            <button
              type="button"
              title={`Edit “${message.name}”`}
              onClick={() => editMessage(tabId, message)}
              className="flex min-w-0 flex-1 items-baseline gap-2 text-left"
            >
              <span className="max-w-[50%] shrink-0 truncate font-medium">{message.name}</span>
              <span className="min-w-0 truncate font-mono text-xs text-muted">
                {describePayload(message.payload).slice(0, 200)}
              </span>
            </button>
            <Button
              className="h-5 px-2 text-xs"
              disabled={!isConnected}
              aria-label={`Send ${message.name}`}
              onClick={() => sendMessage(tabId, message.payload)}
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
