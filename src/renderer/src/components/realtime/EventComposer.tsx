import { Plus } from 'lucide-react';
import { useId } from 'react';
import {
  MAX_ACK_SECONDS,
  MAX_ARGUMENTS,
  type OutgoingOf,
  type Payload,
} from '../../../../shared/realtime/request.ts';
import { useTabMemory } from '../../lib/useTabMemory.ts';
import { compose } from '../../stores/connections.ts';
import { Autocomplete } from '../Autocomplete.tsx';
import { Button, IconButton, inputStyle } from '../ui.tsx';
import { PayloadEditor, PayloadFormat } from './PayloadEditor.tsx';

/** The event, its arguments, and whether the server should confirm it. */
export function EventComposer({
  tabId,
  message,
  actions,
}: {
  tabId: string;
  message: OutgoingOf<'socketio'>;
  actions: React.ReactNode;
}) {
  const { event, args, ack } = message;
  const [chosen, setChosen] = useTabMemory(`${tabId}:argument`, 0);
  const index = Math.min(chosen, args.length - 1);
  const payload = args[index];
  const nameId = useId();
  const change = (changes: Partial<typeof message>) => compose(tabId, { ...message, ...changes });
  const setArgument = (next: Payload) =>
    change({ args: args.map((arg, i) => (i === index ? next : arg)) });
  const label = `Argument ${index + 1}`;
  return (
    <>
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 px-2 py-1">
        <label htmlFor={nameId} className="pl-1 text-xs text-muted">
          Event
        </label>
        <div className="min-w-32 flex-1">
          <Autocomplete
            id={nameId}
            placeholder="Name of the event"
            value={event}
            onValueChange={(next) => change({ event: next })}
            className={`${inputStyle} h-6 w-full font-mono text-xs`}
          />
        </div>
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={ack.enabled}
            onChange={({ target }) => change({ ack: { ...ack, enabled: target.checked } })}
          />
          Acknowledgement
        </label>
        {ack.enabled && (
          <label className="flex items-center gap-1.5 text-xs text-muted">
            within
            <input
              type="number"
              aria-label="Seconds to wait for the acknowledgement"
              min={1}
              max={MAX_ACK_SECONDS}
              value={ack.timeoutSeconds}
              onChange={({ target }) => {
                const seconds = Math.round(target.valueAsNumber);
                if (seconds >= 1 && seconds <= MAX_ACK_SECONDS) {
                  change({ ack: { ...ack, timeoutSeconds: seconds } });
                }
              }}
              className={`${inputStyle} h-6 w-14 text-xs`}
            />
            s
          </label>
        )}
        {actions}
      </div>
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-1 px-2 pb-1">
        <div role="group" aria-label="Arguments" className="flex flex-wrap gap-1">
          {args.map((_, i) => (
            <Button
              key={i}
              variant="quiet"
              aria-pressed={i === index}
              className="h-6 px-2 text-xs"
              onClick={() => setChosen(i)}
            >
              Argument {i + 1}
            </Button>
          ))}
        </div>
        <IconButton
          label="Add an argument"
          disabled={args.length >= MAX_ARGUMENTS}
          onClick={() => {
            change({ args: [...args, { format: 'json', text: '' }] });
            setChosen(args.length);
          }}
        >
          <Plus size={14} />
        </IconButton>
        {payload && (
          <div className="ml-auto flex items-center gap-1">
            <PayloadFormat label={label} payload={payload} onChange={setArgument} />
            <Button
              variant="quiet"
              className="h-6 px-2 text-xs"
              onClick={() => {
                change({ args: args.filter((_, i) => i !== index) });
                setChosen(Math.max(0, index - 1));
              }}
            >
              Remove
            </Button>
          </div>
        )}
      </div>
      {payload ? (
        <PayloadEditor key={index} label={label} payload={payload} onChange={setArgument} />
      ) : (
        <p className="border-t border-line p-4 text-center text-muted">
          The event is sent without arguments.
        </p>
      )}
    </>
  );
}
