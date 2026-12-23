import { useState } from 'react';
import { groupFingerprint, type LanState, type Role } from '../../../shared/lan.ts';
import { attempt } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { activeWorkspace, inOrder, useReady } from '../stores/data.ts';
import { useUi } from '../stores/ui.ts';
import { RoleSelect } from './RoleSelect.tsx';
import { Logo } from './Logo.tsx';
import { Button, Checkbox, inputStyle, Modal } from './ui.tsx';

/** What the state of the network asks of the user. */
export function LanDialogs() {
  const { requests, joining, device } = useReady((s) => s.lan);
  const isNameSkipped = useUi((s) => s.isNameSkipped);
  return (
    <>
      <div className="pointer-events-auto fixed right-4 bottom-10 z-60 flex flex-col gap-2">
        {requests.map((request) => (
          <JoinRequest key={request.id} request={request} />
        ))}
      </div>
      {joining && <JoiningDialog joining={joining} />}
      {device.name === null && !isNameSkipped && <NameDialog suggestion={device.suggestedName} />}
    </>
  );
}

export function Fingerprint({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <p className="text-xs text-muted">{label}</p>
      <p
        aria-label={label}
        className="grid w-max grid-cols-8 gap-x-2 font-mono text-xs select-text"
      >
        {value ? groupFingerprint(value).map((part, i) => <span key={i}>{part}</span>) : '…'}
      </p>
    </div>
  );
}

function NameDialog({ suggestion }: { suggestion: string }) {
  const [name, setName] = useState(suggestion);
  const [error, setError] = useState<string>();
  return (
    <Modal
      title="What should others call you?"
      header={<Logo className="mt-1 mb-5 h-8" />}
      onClose={() => useUi.setState({ isNameSkipped: true })}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          unwrap(api.setDeviceName({ name })).catch((cause: unknown) => setError(messageOf(cause)));
        }}
      >
        <p className="mb-3 text-muted">
          People on your local network see this name if you share something with them. Sharing is
          off until you turn it on.
        </p>
        <input
          aria-label="Your name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(undefined);
          }}
          onFocus={(event) => event.target.select()}
          autoFocus
          autoComplete="off"
          className={`${inputStyle} h-8 w-full`}
        />
        {error && (
          <p role="alert" className="mt-1.5 text-danger">
            {error}
          </p>
        )}
        <div className="mt-4 flex justify-end">
          <Button type="submit" variant="primary">
            Continue
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Never takes the focus, so that nobody is let in by a key that was meant for something else. */
function JoinRequest({ request }: { request: LanState['requests'][number] }) {
  const { lan, projects, documents } = useReady((s) => s);
  const [chosen, setChosen] = useState<Readonly<Record<string, Role | undefined>>>(() =>
    Object.fromEntries(lan.shares.map(({ rootId, role }) => [rootId, role])),
  );
  // Of the documents, only the ones that are shared on their own.
  const own = [
    ...inOrder([...projects.values()].filter((p) => p.hostPeerId === null)),
    ...lan.shares.flatMap(({ rootId }) => documents.get(rootId) ?? []),
  ];
  const roots = own.flatMap(({ id }) => {
    const role = chosen[id];
    return role ? [{ rootId: id, role }] : [];
  });
  const answer = (given: typeof roots | null) =>
    attempt(() => unwrap(api.answerRequest({ requestId: request.id, roots: given })));
  return (
    <section
      role="alert"
      aria-label={`${request.name} wants to join`}
      className="w-100 rounded-lg border border-accent bg-raised p-4 shadow-xl"
    >
      <h2 className="font-semibold">{request.name} wants to join you</h2>
      <p className="mt-1 mb-2 text-xs text-muted">
        From {request.address}. Accept only if you know them and both codes are the same on their
        screen.
      </p>
      <div className="space-y-1.5">
        <Fingerprint label="Their device" value={request.fingerprint} />
        <Fingerprint label="Your device" value={lan.device.fingerprint} />
      </div>
      <fieldset className="mt-3">
        <legend className="text-xs text-muted">What they get, and what they may do</legend>
        <div className="mt-1 max-h-32 overflow-y-auto">
          {own.map(({ id, name }) => (
            <div key={id} className="flex h-8 items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <Checkbox
                  label={name}
                  checked={chosen[id] !== undefined}
                  onChange={({ target }) =>
                    setChosen({ ...chosen, [id]: target.checked ? 'viewer' : undefined })
                  }
                />
                <span className="truncate">{name}</span>
              </label>
              {chosen[id] && (
                <RoleSelect
                  label={`Role in ${name}`}
                  value={chosen[id]}
                  onChange={(role) => setChosen({ ...chosen, [id]: role })}
                />
              )}
            </div>
          ))}
          {own.length === 0 && <p>You have no projects yet.</p>}
        </div>
      </fieldset>
      <div className="mt-3 flex justify-end gap-2">
        <Button onClick={() => answer(null)}>Decline</Button>
        <Button variant="primary" disabled={roots.length === 0} onClick={() => answer(roots)}>
          They match, accept
        </Button>
      </div>
    </section>
  );
}

function JoiningDialog({ joining }: { joining: NonNullable<LanState['joining']> }) {
  const own = useReady((s) => s.lan.device.fingerprint);
  const workspace = useReady((s) => activeWorkspace(s).name);
  const { address, name, fingerprint, isConfirmed, isAccepted, hasCode, error } = joining;
  const who = name ?? address;
  const cancel = () => attempt(() => unwrap(api.cancelJoin()));
  if (error) {
    return (
      <Modal title={`Could not join ${who}`} onClose={cancel}>
        <p role="alert" className="select-text">
          {error}
        </p>
        <div className="mt-4 flex justify-end">
          <Button onClick={cancel}>Close</Button>
        </div>
      </Modal>
    );
  }
  const mustCompare = fingerprint !== null && !hasCode && !isConfirmed;
  return (
    <Modal title={`Joining ${who}`} onClose={cancel}>
      {mustCompare ? (
        <div className="space-y-3">
          <p>
            Compare these codes with the ones on the other screen. If they differ, someone may be
            posing as {name ?? 'the other device'}.
          </p>
          <Fingerprint label="Their device" value={fingerprint} />
          <Fingerprint label="Your device" value={own} />
          <p className="text-muted">
            What they share is added to your workspace “{workspace}”.
            {isAccepted && ` ${who} has accepted.`}
          </p>
        </div>
      ) : (
        <p role="status">
          {fingerprint === null
            ? `Connecting to ${address}…`
            : isConfirmed && !isAccepted
              ? `Waiting for ${who} to accept…`
              : 'Joining…'}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={cancel}>{mustCompare ? 'They differ' : 'Cancel'}</Button>
        {mustCompare && (
          <Button variant="primary" onClick={() => attempt(() => unwrap(api.confirmJoin()))}>
            They match
          </Button>
        )}
      </div>
    </Modal>
  );
}
