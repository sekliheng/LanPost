import { Plus, X } from 'lucide-react';
import { useId } from 'react';
import {
  MAX_SECONDS,
  MAX_USER_PROPERTIES,
  qosLabels,
  qosSchema,
  type MqttProperties,
  type OutgoingOf,
  type Payload,
  type Qos,
} from '../../../../shared/realtime/request.ts';
import { topicProblem } from '../../../../shared/realtime/topics.ts';
import { variablePattern } from '../../../../shared/variables.ts';
import { useTabMemory } from '../../lib/useTabMemory.ts';
import { compose } from '../../stores/connections.ts';
import { Autocomplete } from '../Autocomplete.tsx';
import { NumberSetting } from '../RequestEditor.tsx';
import { Button, IconButton, inputStyle, Note } from '../ui.tsx';
import { PayloadEditor, PayloadFormat } from './PayloadEditor.tsx';

/** The topic, how to deliver the message, and the message itself. */
export function TopicComposer({
  tabId,
  message,
  hasProperties,
  actions,
}: {
  tabId: string;
  message: OutgoingOf<'mqtt'>;
  /** Only version 5.0 has them. */
  hasProperties: boolean;
  actions: React.ReactNode;
}) {
  const { topic, payload, properties } = message;
  const topicId = useId();
  const [part, setPart] = useTabMemory<'payload' | 'properties'>(`${tabId}:part`, 'payload');
  const change = (changes: Partial<typeof message>) => compose(tabId, { ...message, ...changes });
  const setPayload = (next: Payload) => change({ payload: next });
  const problem = topic.trim() && topicProblem(topic.replace(variablePattern, 'x'));
  const { user, expirySeconds, ...texts } = properties;
  const used =
    Object.values(texts).filter((text) => text !== '').length +
    (expirySeconds > 0 ? 1 : 0) +
    user.length;
  const showsProperties = hasProperties && part === 'properties';
  return (
    <>
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 px-2 py-1">
        <label htmlFor={topicId} className="pl-1 text-xs text-muted">
          Topic
        </label>
        <div className="min-w-32 flex-1">
          <Autocomplete
            id={topicId}
            placeholder="home/hall/light"
            value={topic}
            onValueChange={(next) => change({ topic: next })}
            className={`${inputStyle} h-6 w-full font-mono text-xs`}
          />
        </div>
        <QosAndRetain label="message" value={message} onChange={change} />
        {actions}
      </div>
      {problem && (
        <Note role="status" className="shrink-0 px-3 pb-1 text-xs">
          {problem}
        </Note>
      )}
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 px-2 pb-1">
        {hasProperties && (
          <div role="group" aria-label="Parts of the message" className="flex gap-1">
            {(['payload', 'properties'] as const).map((value) => (
              <Button
                key={value}
                variant="quiet"
                aria-pressed={part === value}
                className="h-6 px-2 text-xs"
                onClick={() => setPart(value)}
              >
                {value === 'payload' ? 'Payload' : `Properties${used > 0 ? ` (${used})` : ''}`}
              </Button>
            ))}
          </div>
        )}
        {!showsProperties && (
          <div className="ml-auto flex items-center gap-1">
            <PayloadFormat label="Payload" payload={payload} onChange={setPayload} />
          </div>
        )}
      </div>
      {showsProperties ? (
        <Properties properties={properties} onChange={(next) => change({ properties: next })} />
      ) : (
        <PayloadEditor label="Payload" payload={payload} onChange={setPayload} />
      )}
    </>
  );
}

export function QosAndRetain({
  label,
  value: { qos, retain },
  onChange,
}: {
  label: string;
  value: { qos: Qos; retain: boolean };
  onChange: (changes: { qos?: Qos; retain?: boolean }) => void;
}) {
  return (
    <>
      <select
        aria-label={`QoS of the ${label}`}
        value={qos}
        onChange={({ target }) => onChange({ qos: qosSchema.parse(Number(target.value)) })}
        className={`${inputStyle} h-6 px-1 text-xs`}
      >
        {Object.entries(qosLabels).map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
      <label
        className="flex items-center gap-1.5 text-xs"
        title="The broker keeps the last one for those who subscribe later. An empty one removes it."
      >
        <input
          type="checkbox"
          checked={retain}
          onChange={({ target }) => onChange({ retain: target.checked })}
        />
        Retain
      </label>
    </>
  );
}

const fields = [
  ['contentType', 'Content type', 'application/json'],
  ['responseTopic', 'Response topic', 'home/answers'],
  ['correlationData', 'Correlation data', 'request-1'],
] as const;

function Properties({
  properties,
  onChange,
}: {
  properties: MqttProperties;
  onChange: (properties: MqttProperties) => void;
}) {
  const id = useId();
  const { user } = properties;
  const change = (changes: Partial<MqttProperties>) => onChange({ ...properties, ...changes });
  const setUser = (index: number, changes: Partial<(typeof user)[number]>) =>
    change({ user: user.map((row, i) => (i === index ? { ...row, ...changes } : row)) });
  return (
    <div className="flex min-h-24 flex-1 flex-col gap-3 overflow-y-auto border-t border-line p-3">
      <div className="flex max-w-lg flex-col gap-2">
        {fields.map(([key, label, placeholder]) => (
          <div key={key} className="flex items-center gap-2">
            <label htmlFor={`${id}-${key}`} className="w-32 shrink-0">
              {label}
            </label>
            <div className="min-w-0 flex-1">
              <Autocomplete
                id={`${id}-${key}`}
                placeholder={placeholder}
                value={properties[key]}
                onValueChange={(value) => change({ [key]: value })}
                className={`${inputStyle} w-full font-mono text-xs`}
              />
            </div>
          </div>
        ))}
        <NumberSetting
          label="Expires after … seconds"
          help="The broker drops the message if it could not be delivered by then. 0 means never."
          value={properties.expirySeconds}
          max={MAX_SECONDS}
          isWhole
          onChange={(expirySeconds) => change({ expirySeconds })}
        />
      </div>
      <section aria-label="User properties" className="max-w-lg">
        <h3 className="mb-1">User properties</h3>
        {user.map(({ key, value }, i) => (
          <div key={i} className="mb-1 flex items-center gap-2">
            {(
              [
                ['key', 'Name', key],
                ['value', 'Value', value],
              ] as const
            ).map(([field, label, text]) => (
              <div key={field} className="min-w-0 flex-1">
                <Autocomplete
                  aria-label={`${label} of user property ${i + 1}`}
                  placeholder={label}
                  value={text}
                  onValueChange={(next) => setUser(i, { [field]: next })}
                  className={`${inputStyle} w-full font-mono text-xs`}
                />
              </div>
            ))}
            <IconButton
              label={`Remove ${key || `user property ${i + 1}`}`}
              onClick={() => change({ user: user.filter((_, at) => at !== i) })}
            >
              <X size={13} />
            </IconButton>
          </div>
        ))}
        <Button
          disabled={user.length >= MAX_USER_PROPERTIES}
          onClick={() => change({ user: [...user, { key: '', value: '' }] })}
        >
          <Plus size={13} /> Add a user property
        </Button>
      </section>
    </div>
  );
}
