import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FoundSecret } from '../../../shared/ipc.ts';
import { openRecord } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { closeDialog } from '../stores/ui.ts';
import { Note } from './ui.tsx';

/** Lists what looks like a secret in a project or document, before it goes to someone else. */
export function SecretWarnings({
  rootId,
  what,
  advice,
}: {
  rootId: string;
  what: string;
  advice: string;
}) {
  const [found, setFound] = useState<FoundSecret[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let isCurrent = true;
    unwrap(api.findSecrets({ rootId })).then(
      (list) => isCurrent && setFound(list),
      (cause: unknown) => isCurrent && setError(messageOf(cause)),
    );
    return () => {
      isCurrent = false;
    };
  }, [rootId]);
  if (error) {
    return (
      <Note role="alert">
        This {what} could not be checked for secrets. {error}
      </Note>
    );
  }
  if (found.length === 0) return null;
  return (
    <section
      aria-label="Possible secrets"
      className="rounded border border-warning p-3 select-text"
    >
      <h3 className="flex items-center gap-1.5 font-semibold text-warning">
        <AlertTriangle size={14} /> These places look like they hold a secret
      </h3>
      <p className="mt-1">{advice}</p>
      <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
        {found.map(({ item, name, places }) => (
          <li key={item.id}>
            {item.type !== 'variable' ? (
              <button
                type="button"
                className="font-medium underline"
                onClick={() => {
                  closeDialog();
                  openRecord(item);
                }}
              >
                {name}
              </button>
            ) : (
              <span className="font-medium">Variable {name}</span>
            )}
            : {places.join(', ')}
          </li>
        ))}
      </ul>
    </section>
  );
}
