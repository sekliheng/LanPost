import { useState } from 'react';
import {
  blankValues,
  emptyAuthPayload,
  hasNoValues,
  type AuthPayload,
} from '../../../../shared/realtime/authPayload.ts';
import { attempt } from '../../lib/actions.ts';
import { CodeEditor } from '../CodeEditor.tsx';
import { useSecret } from '../SecretField.tsx';
import { Button } from '../ui.tsx';

/** The Socket.IO auth payload. Typed values are encrypted, and hidden until asked for. */
export function AuthPayloadField({
  value,
  saved,
  onChange,
}: {
  value: AuthPayload;
  /** What the saved record holds. */
  saved: AuthPayload | undefined;
  onChange: (value: AuthPayload) => void;
}) {
  const { secretId } = value;
  const { known, isMissing, isOwners, load, write } = useSecret(secretId, saved);
  const [isHidden, setHidden] = useState(false);
  const isPlain = secretId === null;
  const text = isPlain ? value.text : isHidden ? undefined : known;

  const change = (next: string) => {
    if (!isOwners && hasNoValues(next)) {
      return onChange(next === '' ? emptyAuthPayload : { text: next, secretId: null });
    }
    const id = write(next);
    if (id !== undefined) onChange({ text: blankValues(next), secretId: id });
  };
  const show = () => {
    setHidden(false);
    // Someone else's payload starts with its structure, to fill in.
    if (isMissing) write(value.text);
    else if (known === undefined) attempt(load);
  };
  return (
    <section aria-label="Auth payload" className="mt-6 max-w-xl">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="font-semibold">Auth payload</h3>
        {!isPlain && text !== undefined && (
          <Button
            variant="quiet"
            className="ml-auto h-6 px-2 text-xs"
            onClick={() => setHidden(true)}
          >
            Hide
          </Button>
        )}
      </div>
      <p className="mb-2 text-xs text-muted">
        JSON that is sent when connecting, such as {'{"token": "…"}'}. If you type values in it, all
        of it is encrypted on this computer, and other people only get its structure.
      </p>
      {text !== undefined ? (
        <div className="h-36 border border-field">
          <CodeEditor
            label="Auth payload"
            language="json"
            value={text}
            marksVariables
            onChange={change}
          />
        </div>
      ) : (
        <div className="flex items-center gap-3 border border-line bg-panel p-3">
          <p className="min-w-0 flex-1 text-xs">
            {isMissing
              ? 'Its values are not on this computer. Fill in your own.'
              : 'It holds values that are kept encrypted.'}
          </p>
          <Button className="h-6 shrink-0 text-xs" onClick={show}>
            {isMissing ? 'Fill in' : 'Show and edit'}
          </Button>
        </div>
      )}
    </section>
  );
}
