import { Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { looksSecret } from '../../../shared/findSecrets.ts';
import { fieldLabel } from '../../../shared/merge.ts';
import type { LocalVariable, Variable } from '../../../shared/records.ts';
import { attempt, deleteItem, edit, editField, reportFailure } from '../lib/actions.ts';
import { api, unwrap } from '../lib/api.ts';
import { useCanEdit, useIsShared } from '../lib/sharing.ts';
import { useDraft } from '../lib/useDraft.ts';
import { getReady, inOrder, useReady } from '../stores/data.ts';
import { Autocomplete } from './Autocomplete.tsx';
import { MaskedInput } from './SecretField.tsx';
import { Button, Checkbox, IconButton, Note } from './ui.tsx';

const cell = 'h-7 min-w-0 bg-transparent px-2 select-text focus-visible:bg-canvas';

const show = (value: string | boolean) =>
  typeof value === 'string' ? value : value ? 'On' : 'Off';

/** Variables of an environment, a project, or all projects. Changes are saved as you type. */
export function VariablesTable({
  projectId,
  environmentId,
}: {
  projectId: string | null;
  environmentId: string | null;
}) {
  const variables = useReady((s) => s.variables);
  const list = inOrder(
    [...variables.values()].filter(
      (v) =>
        v.environmentId === environmentId && (environmentId !== null || v.projectId === projectId),
    ),
  );
  const isReadOnly = !useCanEdit(projectId);
  const isShared = useIsShared(projectId);
  const names = list.filter((v) => v.enabled).map((v) => v.key);
  return (
    <>
      <table className="w-full table-fixed border-collapse">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="w-8">
              <span className="sr-only">On</span>
            </th>
            <th className="w-1/4 px-2 py-1 font-normal">Name</th>
            <th className="px-2 font-normal">Shared value</th>
            <th className="px-2 font-normal">Value on this computer</th>
            <th className="w-16">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {list.map((variable, index) => (
            <VariableRow
              key={variable.id}
              variable={variable}
              isReadOnly={isReadOnly}
              isShared={isShared}
              label={`variable ${index + 1}`}
              isRepeated={
                variable.enabled &&
                variable.key !== '' &&
                names.indexOf(variable.key) !== names.lastIndexOf(variable.key)
              }
            />
          ))}
          {!isReadOnly && (
            <NewVariable projectId={projectId} environmentId={environmentId} isShared={isShared} />
          )}
        </tbody>
      </table>
      <p className="px-2 pt-2 text-xs text-muted">
        The value on this computer is used instead of the shared one, and only you have it. A secret
        is encrypted and has no shared value.
      </p>
      <MadeByScripts ownerId={environmentId ?? projectId} />
    </>
  );
}

/** Names that only a script on this computer has set. */
function MadeByScripts({ ownerId }: { ownerId: string | null }) {
  const made = useReady((s) => s.scriptVariables.get(ownerId ?? ''));
  if (!ownerId || !made || made.length === 0) return null;
  return (
    <section className="mt-6">
      <h3 className="mb-1 px-2 font-semibold">Set by scripts on this computer</h3>
      <table aria-label="Set by scripts" className="w-full table-fixed border-collapse">
        <tbody>
          {made.map(({ key, value }) => (
            <tr key={key} className="border-y border-line">
              <th className="w-1/4 truncate px-2 text-left font-normal select-text">{key}</th>
              <td className="truncate border-x border-line px-2 select-text">
                {value ?? <span className="text-muted">Looks secret, so it is encrypted</span>}
              </td>
              <td className="w-16 text-right">
                <IconButton
                  label={`Remove ${key}`}
                  onClick={() => attempt(() => unwrap(api.deleteScripted({ ownerId, key })))}
                >
                  <Trash2 size={13} />
                </IconButton>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-2 pt-2 text-xs text-muted">
        Nobody else gets these. Add a variable with the same name above to share one.
      </p>
    </section>
  );
}

/** Shown in a shared project before a value that looks secret is sent to others. */
function SecretChoice({ onKeep, onShare }: { onKeep: () => void; onShare: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 px-2 pb-1 text-xs">
      <Note tone="warning">This looks like a secret, and the project is shared.</Note>
      <Button className="h-6 px-2 text-xs" onClick={onKeep}>
        Keep it private
      </Button>
      <Button className="h-6 px-2 text-xs" onClick={onShare}>
        Share anyway
      </Button>
    </div>
  );
}

function VariableRow({
  variable,
  label,
  isRepeated,
  isReadOnly,
  isShared,
}: {
  isReadOnly: boolean;
  /** Others can see the shared value. */
  isShared: boolean;
  variable: Variable;
  label: string;
  isRepeated: boolean;
}) {
  const { id, key, value, isSecret, enabled, revision, projectId, environmentId } = variable;
  const local = useReady((s) => s.localVariables.get(id));
  const update = <F extends 'key' | 'value' | 'enabled'>(
    field: F,
    next: Variable[F],
    base = revision,
  ) =>
    reportFailure(
      editField({
        ...{ item: { type: 'variable', id }, base, name: key || 'variable' },
        ...{ label: fieldLabel(field), mine: show(next) },
        theirs: () => show(getReady().variables.get(id)?.[field] ?? ''),
        save: (newest) =>
          edit({ kind: 'updateVariable', id, base: newest, changes: { [field]: next } }),
        ...(field === 'value' && {
          saveCopy: () =>
            attempt(() =>
              edit({
                ...{ kind: 'createVariable', projectId: environmentId ? null : projectId },
                ...{ environmentId, key: `${key}_copy`, value: show(next), isSecret: false },
              }),
            ),
        }),
      }),
    );
  const name = useDraft(key, (next, base) => update('key', next, base), revision);
  /** Typed, but not sent to anyone yet. */
  const [held, setHeld] = useState<string>();
  const saveShared = (next: string, base: number) => {
    if (isShared && looksSecret(key, next) && !looksSecret(key, value)) {
      setHeld(next);
      return Promise.resolve();
    }
    setHeld(undefined);
    return update('value', next, base);
  };
  const shared = useDraft(value, saveShared, revision);
  const keepPrivate = () =>
    attempt(async () => {
      await edit({ kind: 'setSecret', id, isSecret: true });
      await unwrap(api.setLocalValue({ id, value: held ?? '' }));
      setHeld(undefined);
    });
  const toggleSecret = () => {
    // The newest text has to be saved before main moves it.
    shared.flush();
    attempt(() => edit({ kind: 'setSecret', id, isSecret: !isSecret }));
  };
  return (
    <tr className={`group border-y border-line ${enabled ? '' : 'text-muted'}`}>
      <td className="text-center">
        <Checkbox
          label={`Use ${label}`}
          className="align-middle"
          checked={enabled}
          disabled={isReadOnly}
          onChange={(event) => void update('enabled', event.target.checked)}
        />
      </td>
      <td className="border-x border-line">
        <input
          aria-label={`${label} name`}
          value={name.value}
          readOnly={isReadOnly}
          onChange={(event) => name.change(event.target.value)}
          onBlur={name.flush}
          spellCheck={false}
          className={`${cell} w-full`}
        />
        {isRepeated && (
          <Note tone="warning" className="px-2 pb-1 text-xs">
            This name is used twice. The last one counts.
          </Note>
        )}
      </td>
      <td className="border-r border-line">
        {isSecret ? (
          <span className="px-2 text-xs text-muted">Secret, never shared</span>
        ) : (
          <>
            <Autocomplete
              aria-label={`${label} shared value`}
              readOnly={isReadOnly}
              value={shared.value === value ? (held ?? value) : shared.value}
              onValueChange={shared.change}
              onBlur={shared.flush}
              className={cell}
            />
            {held !== undefined && (
              <SecretChoice
                onKeep={keepPrivate}
                onShare={() => void update('value', held).then(() => setHeld(undefined))}
              />
            )}
          </>
        )}
      </td>
      <td>
        <LocalValue
          key={String(isSecret)}
          id={id}
          label={label}
          isSecret={isSecret}
          local={local}
        />
      </td>
      <td className="text-right whitespace-nowrap">
        {!isReadOnly && (
          <>
            <IconButton
              label={isSecret ? `Make ${label} not secret` : `Make ${label} secret`}
              aria-pressed={isSecret}
              className={isSecret ? 'text-brand' : ''}
              onClick={toggleSecret}
            >
              {isSecret ? <Lock size={13} /> : <LockOpen size={13} />}
            </IconButton>
            <IconButton
              label={`Remove ${label}`}
              className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
              onClick={() => deleteItem({ type: 'variable', id }, key || 'variable')}
            >
              <Trash2 size={13} />
            </IconButton>
          </>
        )}
      </td>
    </tr>
  );
}

function LocalValue({
  id,
  label,
  isSecret,
  local,
}: {
  id: string;
  label: string;
  isSecret: boolean;
  local: LocalVariable | undefined;
}) {
  const [loaded, setLoaded] = useState<string>();
  const saved = local?.kind === 'plain' ? local.value : '';
  const { value, change, flush } = useDraft<string>(isSecret ? (loaded ?? '') : saved, (next) =>
    reportFailure(unwrap(api.setLocalValue({ id, value: next === '' ? null : next }))),
  );
  if (!isSecret) {
    return (
      <Autocomplete
        aria-label={`${label} value on this computer`}
        placeholder="Same as shared"
        value={value}
        onValueChange={change}
        onBlur={flush}
        className={cell}
      />
    );
  }
  const text = loaded === undefined && value === '' ? undefined : value;
  return (
    <MaskedInput
      label={`${label} value on this computer`}
      text={text}
      isSaved={local?.kind === 'secret'}
      placeholder="Add your own value"
      onChange={(next) => {
        setLoaded(next);
        change(next);
      }}
      onBlur={flush}
      load={async () => setLoaded((await unwrap(api.revealVariable({ id }))) ?? '')}
      className={cell}
    />
  );
}

/** Becomes a variable on Enter, or when the focus leaves the row. */
function NewVariable({
  isShared,
  ...owner
}: {
  projectId: string | null;
  environmentId: string | null;
  isShared: boolean;
}) {
  const [mustChoose, setMustChoose] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [isSecret, setSecret] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const add = (choice?: 'private' | 'share') => {
    if (name.trim() === '') return;
    if (isShared && !isSecret && choice === undefined && looksSecret(name, value)) {
      setMustChoose(true);
      return;
    }
    setMustChoose(false);
    attempt(async () => {
      await edit({
        ...{ kind: 'createVariable', ...owner, key: name, value },
        isSecret: isSecret || choice === 'private',
      });
      setName('');
      setValue('');
      setSecret(false);
    });
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter' || event.metaKey || event.ctrlKey) return;
    add();
    nameField.current?.focus();
  };
  return (
    <tr
      className="border-y border-line"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) add();
      }}
    >
      <td />
      <td className="border-x border-line">
        <input
          ref={nameField}
          aria-label="New variable name"
          placeholder="Name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          className={`${cell} w-full`}
        />
      </td>
      <td colSpan={2}>
        {isSecret ? (
          <input
            type="password"
            aria-label="New variable value"
            placeholder="Secret value, only on this computer"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            autoComplete="off"
            className={`${cell} w-full`}
          />
        ) : (
          <Autocomplete
            aria-label="New variable value"
            placeholder="Value"
            value={value}
            onValueChange={setValue}
            onKeyDown={onKeyDown}
            className={cell}
          />
        )}
        {mustChoose && <SecretChoice onKeep={() => add('private')} onShare={() => add('share')} />}
      </td>
      <td className="text-right whitespace-nowrap">
        <IconButton
          label="Make the new variable secret"
          aria-pressed={isSecret}
          className={isSecret ? 'text-brand' : ''}
          onClick={() => setSecret(!isSecret)}
        >
          {isSecret ? <Lock size={13} /> : <LockOpen size={13} />}
        </IconButton>
        <IconButton label="Add variable" disabled={name.trim() === ''} onClick={() => add()}>
          <Plus size={14} />
        </IconButton>
      </td>
    </tr>
  );
}
