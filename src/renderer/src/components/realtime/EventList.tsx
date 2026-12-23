import { Plus, X } from 'lucide-react';
import type { ConnectionOf, Listener, ListenerOf } from '../../../../shared/realtime/request.ts';
import { chooseEvents } from '../../lib/actions.ts';
import { Autocomplete } from '../Autocomplete.tsx';
import { Toggle } from '../RequestEditor.tsx';
import { Button, IconButton, inputStyle } from '../ui.tsx';

/** Which events of the server are shown. Applies at once, also while connected. */
export function EventList({
  tabId,
  connection,
  listeners,
}: {
  tabId: string;
  connection: ConnectionOf<'socketio'>;
  listeners: readonly Listener[];
}) {
  const { allEvents } = connection;
  const events = listeners.filter((listener) => listener.type === 'socketio');
  const change = (next: readonly Listener[]) => chooseEvents(tabId, { listeners: [...next] });
  const update = (id: string, changes: Partial<ListenerOf<'socketio'>>) =>
    change(events.map((e) => (e.id === id ? { ...e, ...changes } : e)));
  return (
    <div className="flex max-w-lg flex-col gap-4">
      <Toggle
        label="Show all events"
        help="Turn this off to show only the events you choose below. Changes apply at once."
        checked={allEvents}
        onChange={(isOn) => chooseEvents(tabId, { allEvents: isOn })}
      />
      <section aria-label="Named events">
        {listeners.length > 0 && (
          <ul className="mb-2 flex flex-col gap-1">
            {events.map(({ id, event, enabled }, i) => (
              <li key={id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={`Show ${event || `event ${i + 1}`}`}
                  checked={enabled}
                  onChange={({ target }) => update(id, { enabled: target.checked })}
                />
                <div className="min-w-0 flex-1">
                  <Autocomplete
                    aria-label={`Name of event ${i + 1}`}
                    placeholder="Name of the event"
                    value={event}
                    onValueChange={(next) => update(id, { event: next })}
                    className={`${inputStyle} w-full font-mono text-xs`}
                  />
                </div>
                <IconButton
                  label={`Remove ${event || `event ${i + 1}`}`}
                  onClick={() => change(listeners.filter((listener) => listener.id !== id))}
                >
                  <X size={13} />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <Button
          onClick={() =>
            change([
              ...listeners,
              { type: 'socketio', id: crypto.randomUUID(), event: '', enabled: true },
            ])
          }
        >
          <Plus size={13} /> Add an event
        </Button>
        {allEvents && listeners.length > 0 && (
          <p className="mt-2 text-xs text-muted">
            All events are shown now, so this list has no effect yet.
          </p>
        )}
      </section>
    </div>
  );
}
