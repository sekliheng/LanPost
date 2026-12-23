import { Plus, X } from 'lucide-react';
import {
  qosLabels,
  qosSchema,
  subscriptionColors,
  type Listener,
  type ListenerOf,
} from '../../../../shared/realtime/request.ts';
import { filterProblem } from '../../../../shared/realtime/topics.ts';
import { variablePattern } from '../../../../shared/variables.ts';
import { applySubscriptions, editSubscriptions } from '../../lib/actions.ts';
import { useConnections } from '../../stores/connections.ts';
import { Autocomplete } from '../Autocomplete.tsx';
import { Button, IconButton, inputStyle } from '../ui.tsx';
import { Swatch } from './Swatch.tsx';

type Subscription = ListenerOf<'mqtt'>;

/** What a request subscribes to. Applies at once, also while connected. */
export function SubscriptionList({
  tabId,
  listeners,
}: {
  tabId: string;
  listeners: readonly Listener[];
}) {
  const subscriptions = listeners.filter((listener) => listener.type === 'mqtt');
  const status = useConnections((s) => s[tabId]?.status);
  const change = (next: Subscription[], isTyping = false) => {
    editSubscriptions(tabId, next);
    // A topic that is being typed would subscribe to every beginning of it.
    if (!isTyping) applySubscriptions(tabId);
  };
  const nextColor =
    subscriptionColors.find((color) => !subscriptions.some((s) => s.color === color)) ?? 'teal';
  return (
    <section aria-label="Subscriptions" className="flex flex-col gap-3">
      {subscriptions.length > 0 && (
        <ul className="flex flex-col gap-2">
          {subscriptions.map((subscription, i) => (
            <SubscriptionRow
              key={subscription.id}
              subscription={subscription}
              name={subscription.topic || `subscription ${i + 1}`}
              number={i + 1}
              state={
                status?.phase === 'connected'
                  ? status.subscriptions.find(({ id }) => id === subscription.id)
                  : undefined
              }
              onChange={(changes, isTyping) =>
                change(
                  subscriptions.map((s) => (s.id === subscription.id ? { ...s, ...changes } : s)),
                  isTyping,
                )
              }
              onApply={() => applySubscriptions(tabId)}
              onRemove={() => change(subscriptions.filter((s) => s.id !== subscription.id))}
            />
          ))}
        </ul>
      )}
      <Button
        className="self-start"
        onClick={() =>
          change(
            [
              ...subscriptions,
              {
                ...{ type: 'mqtt', id: crypto.randomUUID(), topic: '', qos: 0, enabled: true },
                ...{ color: nextColor, description: '' },
              },
            ],
            true,
          )
        }
      >
        <Plus size={13} /> Add a subscription
      </Button>
      <p className="max-w-lg text-xs text-muted">
        A + stands for one level of a topic, and a # at the end for everything below it. For
        example, home/+/light and home/#. Changes apply at once while you are connected.
      </p>
    </section>
  );
}

function SubscriptionRow({
  subscription: { id, topic, qos, enabled, color, description },
  name,
  number,
  state,
  onChange,
  onApply,
  onRemove,
}: {
  subscription: Subscription;
  name: string;
  number: number;
  state: { qos: number | null; problem: string | null } | undefined;
  onChange: (changes: Partial<Subscription>, isTyping?: boolean) => void;
  onApply: () => void;
  onRemove: () => void;
}) {
  const typed =
    topic.trim() === '' ? undefined : filterProblem(topic.replace(variablePattern, 'x'));
  const problem = typed ?? (enabled ? state?.problem : undefined);
  const isGranted = enabled && !problem && typeof state?.qos === 'number';
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="checkbox"
          aria-label={`Subscribe to ${name}`}
          checked={enabled}
          onChange={({ target }) => onChange({ enabled: target.checked })}
        />
        <Swatch color={color} />
        <div
          className="min-w-40 flex-2"
          onBlur={onApply}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.defaultPrevented) return;
            // Or the same key would press a button of the question that may open.
            event.preventDefault();
            onApply();
          }}
        >
          <Autocomplete
            aria-label={`Topic of subscription ${number}`}
            aria-describedby={`${id}-state`}
            placeholder="home/+/light"
            value={topic}
            onValueChange={(next) => onChange({ topic: next }, true)}
            className={`${inputStyle} w-full font-mono text-xs`}
          />
        </div>
        <select
          aria-label={`QoS of ${name}`}
          value={qos}
          onChange={({ target }) => onChange({ qos: qosSchema.parse(Number(target.value)) })}
          className={`${inputStyle} text-xs`}
        >
          {Object.entries(qosLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label={`Color of ${name}`}
          value={color}
          onChange={({ target }) => {
            const next = subscriptionColors.find((c) => c === target.value);
            if (next) onChange({ color: next });
          }}
          className={`${inputStyle} text-xs`}
        >
          {subscriptionColors.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <input
          aria-label={`Description of ${name}`}
          placeholder="Description"
          maxLength={1_000}
          value={description}
          onChange={({ target }) => onChange({ description: target.value }, true)}
          className={`${inputStyle} min-w-24 flex-1 text-xs`}
        />
        <IconButton label={`Remove ${name}`} onClick={onRemove}>
          <X size={13} />
        </IconButton>
      </div>
      <p
        id={`${id}-state`}
        role="status"
        className={`ml-8 text-xs ${problem ? 'text-danger' : 'text-muted'} empty:hidden`}
      >
        {problem ??
          (isGranted
            ? `Subscribed with QoS ${state.qos}${state.qos !== null && state.qos < qos ? ', the most that the broker allows' : ''}`
            : '')}
      </p>
    </li>
  );
}
