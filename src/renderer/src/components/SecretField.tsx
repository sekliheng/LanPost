import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { emptySecret, isOnlyReferences, type SecretText } from '../../../shared/auth.ts';
import { attempt } from '../lib/actions.ts';
import { useItemAccess } from '../lib/sharing.ts';
import { api, unwrap } from '../lib/api.ts';
import { Autocomplete } from './Autocomplete.tsx';
import { IconButton, inputStyle } from './ui.tsx';

/** A masked field. The text only comes here from main when the user asks to see it. */
export function MaskedInput({
  label,
  text,
  isSaved,
  onChange,
  load,
  className = '',
  placeholder = '',
  ...props
}: Omit<React.ComponentProps<'input'>, 'value' | 'onChange' | 'type'> & {
  label: string;
  /** Undefined until it is loaded or typed. */
  text: string | undefined;
  isSaved: boolean;
  onChange: (text: string) => void;
  /** Fetches the saved text, so that it can be shown and edited. */
  load: () => Promise<void>;
}) {
  const [isShown, setShown] = useState(false);
  const toggle = () =>
    attempt(async () => {
      if (!isShown && text === undefined && isSaved) await load();
      setShown(!isShown);
    });
  const isReference = isOnlyReferences(text ?? '');
  const shared = {
    'aria-label': label,
    placeholder: isSaved && text === undefined ? '••••••••' : placeholder,
    className: `${className} pr-8`,
  };
  return (
    <div className="relative min-w-0 flex-1">
      {isShown || isReference ? (
        <Autocomplete {...props} {...shared} value={text ?? ''} onValueChange={onChange} />
      ) : (
        <input
          {...props}
          {...shared}
          type="password"
          autoComplete="off"
          value={text ?? ''}
          onChange={(event) => onChange(event.target.value)}
          className={`w-full ${shared.className}`}
        />
      )}
      {!isReference && (
        <IconButton
          label={isShown ? `Hide ${label}` : `Show ${label}`}
          className="absolute top-0.5 right-0.5"
          onClick={toggle}
        >
          {isShown ? <EyeOff size={13} /> : <Eye size={13} />}
        </IconButton>
      )}
    </div>
  );
}

/** Secrets made here. Others may also be used by a saved request, a copy or the history. */
const madeHere = new Set<string>();

/**
 * The text behind a `secretId`. It only comes here from main when it is asked for. `saved` is what
 * the saved record holds, which must not change before the user saves.
 */
export function useSecret(secretId: string | null, saved: { secretId: string | null } | undefined) {
  const [text, setText] = useState<{ id: string; text: string }>();
  // In someone else's item, the value is kept for the owner's field, not as a change to it.
  const isOwners =
    useItemAccess() !== 'own' &&
    secretId !== null &&
    (saved === undefined || saved.secretId === secretId);
  const [isMissing, setMissing] = useState(false);
  useEffect(() => {
    if (secretId === null) return;
    let isCurrent = true;
    attempt(async () => {
      const found = await unwrap(api.getKnownSecrets([secretId]));
      if (isCurrent) setMissing(!found.includes(secretId));
    });
    return () => {
      isCurrent = false;
    };
  }, [secretId]);

  const store = (id: string, value: string) => {
    setText({ id, text: value });
    attempt(() => unwrap(api.setSecret({ secretId: id, value })));
  };
  return {
    known: text !== undefined && text.id === secretId ? text.text : undefined,
    isMissing,
    isOwners,
    load: async () => {
      if (secretId === null) return;
      const found = await unwrap(api.getSecret({ secretId }));
      if (found === null)
        throw new Error(`This computer does not have this value. Enter it again.`);
      setText({ id: secretId, text: found });
    },
    /** Returns the ID to keep in the record, or undefined if the record stays as it is. */
    write: (value: string): string | undefined => {
      if (isOwners) {
        setMissing(value === '');
        store(secretId, value);
        return undefined;
      }
      const canReplace =
        secretId !== null && madeHere.has(secretId) && secretId !== saved?.secretId;
      const id = canReplace ? secretId : crypto.randomUUID();
      madeHere.add(id);
      setMissing(false);
      store(id, value);
      return id;
    },
  };
}

/** A password or token in auth settings. It can also name a variable, such as {{token}}. */
export function SecretField({
  label,
  value,
  saved,
  isReadOnly,
  onChange,
}: {
  label: string;
  value: SecretText;
  isReadOnly: boolean;
  /** The secret in the saved record. */
  saved: SecretText | undefined;
  onChange: (value: SecretText) => void;
}) {
  const { secretId } = value;
  const { known, isMissing, isOwners, load, write } = useSecret(secretId, saved);
  const change = (next: string) => {
    if (!isOwners && next === '') return onChange(emptySecret);
    if (!isOwners && isOnlyReferences(next)) return onChange({ text: next, secretId: null });
    const id = write(next);
    if (id !== undefined) onChange({ text: '', secretId: id });
  };
  return (
    <MaskedInput
      label={label}
      text={secretId === null ? value.text : known}
      isSaved={secretId !== null && !isMissing}
      placeholder={secretId !== null ? 'Add your own value' : ''}
      readOnly={isReadOnly && !isOwners}
      onChange={change}
      load={load}
      className={inputStyle}
    />
  );
}
