import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Invite } from '../../../shared/lan.ts';
import type { FoundSecret } from '../../../shared/ipc.ts';
import { attempt, copyText, openPage, openRecord, updateSettings } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { describePeer } from '../lib/sharing.ts';
import { useReady } from '../stores/data.ts';
import { closeDialog } from '../stores/ui.ts';
import { Button, inputStyle, Modal } from './ui.tsx';

export function ShareDialog({ projectId }: { projectId: string }) {
  const project = useReady((s) => s.projects.get(projectId));
  const lan = useReady((s) => s.lan);
  const share = lan.shares.find((s) => s.projectId === projectId);
  if (!project) return null;
  return (
    <Modal title={`Share “${project.name}” on the local network`} onClose={closeDialog} isWide>
      <div className="max-h-[60vh] space-y-4 overflow-y-auto">
        <SecretWarnings projectId={projectId} />
        {lan.status !== 'on' ? (
          <TurnOn />
        ) : share ? (
          <>
            <InviteCode projectId={projectId} />
            <People projectId={projectId} people={share.people} />
            <p className="text-muted">
              People can also find “{lan.device.name}” under Network, or enter{' '}
              {lan.addresses.map((address) => `${address}:${lan.port}`).join(' or ')}. You are asked
              before they get in.
            </p>
          </>
        ) : (
          <p>
            People you let in can view this project and send its requests from their own computer.
            They cannot change it. Your secrets, cookies, history, global variables and files are
            never sent.
          </p>
        )}
      </div>
      <div className="mt-4 flex gap-2">
        {share && (
          <Button
            variant="danger"
            onClick={() => attempt(() => unwrap(api.stopSharing({ projectId })))}
          >
            Stop sharing
          </Button>
        )}
        <span className="flex-1" />
        <Button onClick={closeDialog}>{share ? 'Done' : 'Cancel'}</Button>
        {!share && lan.status === 'on' && (
          <Button
            variant="primary"
            onClick={() => attempt(() => unwrap(api.offerProject({ projectId })))}
          >
            Share project
          </Button>
        )}
      </div>
    </Modal>
  );
}

function TurnOn() {
  const { status, error, device } = useReady((s) => s.lan);
  if (status === 'error' || device.name === null) {
    return (
      <div className="space-y-2">
        <p role="alert">{error ?? 'Choose a name for this device before you share.'}</p>
        <Button
          onClick={() => {
            closeDialog();
            openPage('network');
          }}
        >
          Open Network
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <p>
        LAN sharing is off. When it is on, others on your network can see this device as “
        {device.name}”, but nothing else until you let them in.
      </p>
      <Button
        variant="primary"
        disabled={status === 'starting'}
        onClick={() => updateSettings({ lanEnabled: true })}
      >
        {status === 'starting' ? 'Turning on…' : 'Turn on LAN sharing'}
      </Button>
    </div>
  );
}

function SecretWarnings({ projectId }: { projectId: string }) {
  const [found, setFound] = useState<FoundSecret[]>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let isCurrent = true;
    unwrap(api.findSecrets({ projectId })).then(
      (list) => isCurrent && setFound(list),
      (cause: unknown) => isCurrent && setError(messageOf(cause)),
    );
    return () => {
      isCurrent = false;
    };
  }, [projectId]);
  if (error) {
    return (
      <p role="alert" className="text-danger">
        This project could not be checked for secrets. {error}
      </p>
    );
  }
  if (found.length === 0) return null;
  return (
    <section
      aria-label="Possible secrets"
      className="rounded border border-danger/50 p-3 select-text"
    >
      <h3 className="flex items-center gap-1.5 font-semibold text-danger">
        <AlertTriangle size={14} /> These places look like they hold a secret
      </h3>
      <p className="mt-1">
        Others will see them. To keep a value private, put it in a secret variable or in the auth
        settings.
      </p>
      <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
        {found.map(({ item, name, places }) => (
          <li key={item.id}>
            {item.type === 'request' || item.type === 'example' ? (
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

function InviteCode({ projectId }: { projectId: string }) {
  const [invite, setInvite] = useState<Invite>();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!invite) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [invite]);
  const create = () =>
    attempt(async () => {
      setInvite(await unwrap(api.createInvite({ projectId })));
      setNow(Date.now());
    });
  const left = invite ? Math.max(0, Math.ceil((invite.expiresAt - now) / 1_000)) : 0;
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  return (
    <section aria-label="Invite code">
      <h3 className="font-semibold">Invite with a code</h3>
      <p className="mb-2 text-muted">
        Send it to one person, for example by chat. It lets them in without asking you, and works
        once, for 10 minutes.
      </p>
      {invite && left > 0 ? (
        <>
          <textarea
            readOnly
            aria-label="Invite code"
            value={invite.code}
            rows={3}
            onFocus={(event) => event.target.select()}
            className={`${inputStyle} h-auto w-full resize-none py-1.5 font-mono text-xs break-all`}
          />
          <div className="mt-1 flex items-center gap-2">
            <Button onClick={() => copyText(invite.code)}>Copy code</Button>
            <Button variant="quiet" onClick={create}>
              New code
            </Button>
            <span className="text-xs text-muted">Expires in {time}</span>
          </div>
        </>
      ) : (
        <div className="flex items-center gap-2">
          <Button onClick={create}>Create invite code</Button>
          {invite && <span className="text-xs text-muted">The last code has expired.</span>}
        </div>
      )}
    </section>
  );
}

function People({
  projectId,
  people,
}: {
  projectId: string;
  people: readonly { peerId: string }[];
}) {
  const peers = useReady((s) => s.lan.peers);
  const has = (id: string) => people.some(({ peerId }) => peerId === id);
  return (
    <section aria-label="People with access">
      <h3 className="mb-1 font-semibold">People with access</h3>
      {people.length === 0 && <p className="text-muted">Nobody yet.</p>}
      <ul>
        {peers
          .toSorted((a, b) => Number(has(b.id)) - Number(has(a.id)))
          .map((peer) => (
            <li key={peer.id} className="flex h-9 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">
                {peer.name} <span className="text-xs text-muted">{describePeer(peer)}</span>
              </span>
              {has(peer.id) ? (
                <>
                  <span className="text-xs text-muted">Can view</span>
                  <Button
                    aria-label={`Remove ${peer.name}`}
                    onClick={() =>
                      attempt(() => unwrap(api.revokeAccess({ projectId, peerId: peer.id })))
                    }
                  >
                    Remove
                  </Button>
                </>
              ) : (
                <Button
                  aria-label={`Give ${peer.name} access`}
                  onClick={() =>
                    attempt(() => unwrap(api.grantAccess({ projectId, peerId: peer.id })))
                  }
                >
                  Give access
                </Button>
              )}
            </li>
          ))}
      </ul>
    </section>
  );
}
