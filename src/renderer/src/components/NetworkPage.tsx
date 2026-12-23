import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { APP_NAME } from '../../../shared/app.ts';
import type { FirewallStatus, LanPeer, Role } from '../../../shared/lan.ts';
import { attempt, openShare, updateSettings } from '../lib/actions.ts';
import { api, unwrap } from '../lib/api.ts';
import { describePeer, nameOfRoot } from '../lib/sharing.ts';
import { activeWorkspace, getReady, useReady } from '../stores/data.ts';
import { notify, openDialog } from '../stores/ui.ts';
import { Fingerprint } from './LanDialogs.tsx';
import { SavedField, Section } from './SettingsPage.tsx';
import { Button, Checkbox, inputStyle, Note } from './ui.tsx';

export function NetworkPage() {
  const lan = useReady((s) => s.lan);
  const isWanted = useReady((s) => s.settings.lanEnabled);
  const isMac = useReady((s) => s.info.platform === 'darwin');
  const { status, error, device, port, addresses, firewall } = lan;
  // Someone who is connected proves that it works.
  const isReached = lan.peers.some(({ isOnline }) => isOnline);
  return (
    <div className="max-w-2xl p-8">
      <h1 className="text-lg font-semibold">Network</h1>
      <p className="mb-5 text-muted">
        Share projects directly with people on your local network. Nothing goes through a server.
      </p>
      <label className="mb-2 flex items-center gap-2 font-medium">
        <Checkbox
          label="Share on the local network"
          role="switch"
          checked={isWanted}
          disabled={device.name === null && !isWanted}
          onChange={(event) => updateSettings({ lanEnabled: event.target.checked })}
        />
        Share on the local network
      </label>
      {!isMac && status === 'off' && (
        <p className="mb-2 text-muted">
          The first time, Windows asks whether {APP_NAME} may use your networks. Choose Allow, so
          that others can connect to you. This may need an administrator.
        </p>
      )}
      <div role="status" className="mb-6 text-muted select-text">
        {status === 'off' &&
          (device.name === null
            ? 'Enter your name below, then turn this on.'
            : 'Off. Others cannot see this device, and shared projects are not updated.')}
        {status === 'starting' && 'Turning on…'}
        {status === 'on' &&
          (addresses.length > 0
            ? `On, at ${addresses.map((address) => `${address}:${port}`).join(' and ')}`
            : 'On, but this computer is not connected to a local network.')}
        {status === 'error' && <Note>{error}</Note>}
      </div>
      {lan.isIdentityLost && <LostIdentity />}
      {lan.isNetworkBlocked && <Blocked />}
      {!isReached && firewall !== 'ok' && firewall !== 'unknown' && (
        <FirewallHelp status={firewall} />
      )}

      <Section
        id="device"
        title="This device"
        help="Others see this name. The fingerprint proves that it is really you."
      >
        <div className="mb-3 flex max-w-lg gap-2">
          <SavedField
            label="Your name"
            value={device.name ?? ''}
            placeholder={device.suggestedName}
            onSave={(name) => attempt(() => unwrap(api.setDeviceName({ name })))}
            className="flex-1"
          />
          <PortField />
        </div>
        {device.fingerprint && <Fingerprint label="Fingerprint" value={device.fingerprint} />}
      </Section>

      {status === 'on' && <Join />}
      <Shared />
      <People />
      <Help />
    </div>
  );
}

function PortField() {
  const wanted = useReady((s) => s.settings.lanPort);
  const actual = useReady((s) => s.lan.port);
  return (
    <div className="w-32">
      <SavedField
        label="Port"
        value={String(wanted)}
        onSave={(text) => {
          const lanPort = Number(text);
          if (Number.isInteger(lanPort) && lanPort >= 1024 && lanPort <= 65_535) {
            updateSettings({ lanPort });
          } else notify({ tone: 'error', message: 'The port must be from 1024 to 65535.' });
        }}
      />
      {actual !== null && actual !== wanted && (
        <Note tone="warning" className="mt-1 text-xs">
          {wanted} is in use, so {actual} is used.
        </Note>
      )}
    </div>
  );
}

const resetIdentity = () =>
  openDialog({
    kind: 'confirm',
    title: 'Create a new identity?',
    message:
      'This device gets a new key and certificate. Everyone you have paired with will block it until they remove it and pair again.',
    confirm: 'Create new identity',
    run: () => attempt(() => unwrap(api.resetIdentity())),
  });

const LostIdentity = () => (
  <div role="alert" className="mb-6 rounded border border-warning p-3">
    <Note tone="warning" className="mb-2">
      If unlocking your system’s secure storage and restarting {APP_NAME} does not help, create a
      new identity. People you have paired with then have to pair again.
    </Note>
    <Button onClick={resetIdentity}>Create new identity…</Button>
  </div>
);

const Blocked = () => (
  <div role="alert" className="mb-6 flex gap-2 rounded border border-warning p-3">
    <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" />
    <p>
      macOS does not let {APP_NAME} reach the local network. Open System Settings, then Privacy &
      Security, then Local Network, and turn on {APP_NAME}. Then turn sharing off and on here.
    </p>
  </div>
);

const firewallHelp: Record<Exclude<FirewallStatus, 'ok' | 'unknown'>, string> = {
  blocked: `Windows Firewall blocks ${APP_NAME}, so others cannot connect to you. Open Windows Security, Firewall & network protection, Allow an app through firewall. Choose Change settings, and tick Private for ${APP_NAME}.`,
  not_allowed: `Windows Firewall may keep others from connecting to you. If Windows asks about ${APP_NAME}, choose Allow. If it does not ask, open Windows Security, Firewall & network protection, Allow an app through firewall, and add ${APP_NAME}.`,
  other_network: `Windows Firewall allows ${APP_NAME}, but not on the kind of network you use now. For your home or office network, open Settings, Network & internet, the properties of your network, and choose Private network.`,
};

const FirewallHelp = ({ status }: { status: keyof typeof firewallHelp }) => (
  <div role="alert" className="mb-6 flex gap-2 rounded border border-warning p-3">
    <AlertTriangle size={15} className="mt-0.5 shrink-0 text-warning" />
    <div>
      <p className="mb-2">{firewallHelp[status]} You can still join others.</p>
      <Button onClick={() => attempt(() => unwrap(api.checkFirewall()))}>Check again</Button>
    </div>
  </div>
);

function Join() {
  const nearby = useReady((s) => s.lan.nearby);
  const peers = useReady((s) => s.lan.peers);
  const [code, setCode] = useState('');
  const [address, setAddress] = useState('');
  type Target = Parameters<typeof api.joinDevice>[0]['target'];
  const join = (target: Target, done?: () => void) =>
    attempt(async () => {
      await unwrap(api.joinDevice({ target, workspaceId: activeWorkspace(getReady()).id }));
      done?.();
    });
  const isJoined = (id: string) =>
    peers.some((peer) => peer.id === id && peer.link?.status === 'connected');
  return (
    <Section id="join" title="Join someone">
      <div className="max-w-lg space-y-3">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            join({ kind: 'code', code }, () => setCode(''));
          }}
        >
          <input
            aria-label="Invite code"
            placeholder="Paste an invite code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={`${inputStyle} flex-1 font-mono text-xs`}
          />
          <Button type="submit" disabled={code.trim() === ''}>
            Join with code
          </Button>
        </form>
        <div>
          <h3 className="text-xs text-muted">On your network</h3>
          <ul aria-label="On your network">
            {nearby.map((device) => (
              <li key={device.deviceId} className="flex h-9 items-center gap-2">
                <span className="min-w-0 flex-1 truncate">
                  {device.name} <span className="text-xs text-muted">{device.address}</span>
                </span>
                {isJoined(device.deviceId) ? (
                  <span className="text-xs text-muted">Joined</span>
                ) : (
                  <Button
                    aria-label={`Ask to join ${device.name}`}
                    onClick={() => join({ kind: 'nearby', deviceId: device.deviceId })}
                  >
                    Ask to join
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {nearby.length === 0 && (
            <p className="py-1">
              Nobody found yet. Some networks block discovery. An invite code or an address works
              there too.
            </p>
          )}
        </div>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            join({ kind: 'address', address }, () => setAddress(''));
          }}
        >
          <input
            aria-label="Address"
            placeholder="Or enter an address, such as 192.168.0.5:47321"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            className={`${inputStyle} flex-1`}
          />
          <Button type="submit" disabled={address.trim() === ''}>
            Ask to join
          </Button>
        </form>
      </div>
    </Section>
  );
}

function Shared() {
  const shares = useReady((s) => s.lan.shares);
  const ready = useReady((s) => s);
  return (
    <Section id="shared" title="What you share">
      {shares.length === 0 && (
        <p className="text-muted">
          None. Right-click a project or document and choose “Share on local network…”.
        </p>
      )}
      <ul className="max-w-lg">
        {shares.map(({ rootId, people }) => (
          <li key={rootId} className="flex h-9 items-center gap-2">
            <span className="min-w-0 flex-1 truncate">
              {nameOfRoot(rootId, ready)}{' '}
              <span className="text-xs text-muted">
                {people.length === 1 ? '1 person' : `${people.length} people`}
              </span>
            </span>
            <Button
              aria-label={`Manage ${nameOfRoot(rootId, ready)}`}
              onClick={() => openShare(rootId)}
            >
              Manage…
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function People() {
  const peers = useReady((s) => s.lan.peers);
  return (
    <Section
      id="people"
      title="People you trust"
      help="Paired devices. Each one is recognized by its certificate."
    >
      {peers.length === 0 && <p className="text-muted">Nobody yet.</p>}
      <ul className="max-w-lg space-y-2">
        {peers.map((peer) => (
          <PeerItem key={peer.id} peer={peer} />
        ))}
      </ul>
    </Section>
  );
}

function PeerItem({ peer }: { peer: LanPeer }) {
  const ready = useReady((s) => s);
  const { lan, projects, documents } = ready;
  const names = (ids: readonly string[]) =>
    ids.map((id) => `“${nameOfRoot(id, ready)}”`).join(', ');
  const givenAs = (role: Role) =>
    lan.shares
      .filter(({ people }) => people.some((p) => p.peerId === peer.id && p.role === role))
      .map(({ rootId }) => rootId);
  const [viewed, edited] = [givenAs('viewer'), givenAs('editor')];
  const given = [
    ...(viewed.length > 0 ? [`Can view ${names(viewed)}`] : []),
    ...(edited.length > 0 ? [`Can edit ${names(edited)}`] : []),
  ];
  const received = [...projects.values(), ...documents.values()]
    .filter(({ hostPeerId }) => hostPeerId === peer.id)
    .map(({ id }) => id);
  const { link } = peer;
  const canRetry =
    lan.status === 'on' && (link?.status === 'offline' || link?.status === 'blocked');
  const remove = () =>
    openDialog({
      kind: 'confirm',
      title: `Remove ${peer.name}?`,
      message: `${peer.name} loses access to what you share at once, and what they share with you is removed from this computer. To share again, you have to pair again.`,
      confirm: `Remove ${peer.name}`,
      isDeletion: true,
      run: () => attempt(() => unwrap(api.forgetPeer({ peerId: peer.id }))),
    });
  return (
    <li aria-label={peer.name} className="rounded border border-line p-3">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {peer.name} <span className="font-normal text-muted">{describePeer(peer)}</span>
          </p>
          <p className="text-xs text-muted">
            {given.length > 0 ? given.join('. ') : 'Cannot see anything of yours'}
            {received.length > 0 && `. Shares ${names(received)} with you`}
          </p>
        </div>
        {canRetry && (
          <Button
            aria-label={`Connect to ${peer.name} again`}
            onClick={() => attempt(() => unwrap(api.reconnect({ peerId: peer.id })))}
          >
            Try again
          </Button>
        )}
        <Button aria-label={`Remove ${peer.name}`} onClick={remove}>
          Remove
        </Button>
      </div>
      {link?.message &&
        (link.status === 'blocked' ? (
          <Note className="mt-2 text-xs select-text">{link.message}</Note>
        ) : (
          <p className="mt-2 text-xs text-muted select-text">{link.message}</p>
        ))}
      <details className="mt-1 text-xs">
        <summary className="w-max text-muted">Fingerprint</summary>
        <Fingerprint label={`Fingerprint of ${peer.name}`} value={peer.fingerprint} />
      </details>
    </li>
  );
}

function Help() {
  const platform = useReady((s) => s.info.platform);
  const port = useReady((s) => s.lan.port ?? s.settings.lanPort);
  return (
    <Section id="network-help" title="If others cannot connect">
      <ul className="max-w-lg list-disc space-y-1.5 pl-4">
        <li>Both computers must be on the same network. Guest Wi-Fi often keeps devices apart.</li>
        {platform === 'darwin' && (
          <>
            <li>
              macOS asks once whether {APP_NAME} may find devices on your local network. If you
              declined, turn it on in System Settings, under Privacy & Security, Local Network.
            </li>
            <li>
              If the macOS firewall is on, allow incoming connections for {APP_NAME} in System
              Settings, under Network, Firewall, Options.
            </li>
          </>
        )}
        {platform === 'linux' && (
          <li>
            If a firewall is on, allow TCP port {port}, and UDP port 5353 for finding devices. With
            ufw: sudo ufw allow {port}/tcp
          </li>
        )}
        {platform === 'win32' && (
          <>
            <li>
              Windows asks once whether {APP_NAME} may communicate on networks. Allow private
              networks. If you declined, open Windows Security, Firewall & network protection, Allow
              an app through firewall, and tick Private for {APP_NAME}.
            </li>
            <li>
              Windows treats new networks as public. For your home or office network, choose Private
              in Settings, under Network & internet.
            </li>
          </>
        )}
        <li>A managed firewall has to allow incoming TCP connections on port {port}.</li>
        <li>A VPN can hide your local network. Try without it.</li>
      </ul>
    </Section>
  );
}
