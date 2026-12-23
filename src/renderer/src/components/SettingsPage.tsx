import { Monitor, Moon, Plus, Sun } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import type { SettingsSecret, UpdateCheck } from '../../../shared/ipc.ts';
import {
  MESSAGE_LIMITS,
  themeSchema,
  type ClientCertificate,
  type ProxySettings,
} from '../../../shared/settings.ts';
import { APP_NAME } from '../../../shared/app.ts';
import { attempt, updateSettings } from '../lib/actions.ts';
import { api, unwrap } from '../lib/api.ts';
import { useReady } from '../stores/data.ts';
import { notify } from '../stores/ui.ts';
import { FileField } from './FileField.tsx';
import { Logo } from './Logo.tsx';
import { Button, inputStyle } from './ui.tsx';

const themes = [
  { value: 'system', label: 'System', icon: Monitor },
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
] as const;

export function SettingsPage() {
  const theme = useReady((s) => s.settings.theme);
  const info = useReady((s) => s.info);
  return (
    <div className="max-w-2xl p-8">
      <h1 className="mb-6 text-lg font-semibold">Settings</h1>
      <Section id="theme" title="Theme">
        <RadioGroup.Root
          aria-labelledby="theme"
          value={theme}
          onValueChange={(value) => updateSettings({ theme: themeSchema.parse(value) })}
          className="flex gap-2"
        >
          {themes.map(({ value, label, icon: Icon }) => (
            <RadioGroup.Item
              key={value}
              value={value}
              className="flex h-8 items-center gap-2 rounded border border-line px-3 hover:bg-hover data-[state=checked]:border-accent data-[state=checked]:bg-selected"
            >
              <Icon size={15} />
              {label}
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
      </Section>
      <ProxySection />
      <CaSection />
      <ClientCertificateSection />
      <MessagesSection />
      <Section id="about" title="About">
        <Logo className="mt-3 mb-4 h-9" />
        <dl className="grid grid-cols-[8rem_1fr] gap-y-1.5">
          <dt className="text-muted">Version</dt>
          <dd className="select-text">{info.version}</dd>
          <dt className="text-muted">Profile</dt>
          <dd className="select-text">{info.profile}</dd>
          <dt className="text-muted">Data folder</dt>
          <dd className="break-all select-text">{info.dataFolder}</dd>
        </dl>
        <Updates />
      </Section>
    </div>
  );
}

function Updates() {
  const current = useReady((s) => s.info.version);
  const [found, setFound] = useState<UpdateCheck | 'checking'>();
  const check = () =>
    attempt(async () => {
      setFound('checking');
      try {
        setFound(await unwrap(api.checkForUpdates()));
      } catch (error) {
        setFound(undefined);
        throw error;
      }
    });
  const isChecking = found === 'checking';
  const update = !isChecking && found?.isNewer ? found : undefined;
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={isChecking} onClick={check}>
          Check for updates
        </Button>
        <p role="status" className="select-text">
          {isChecking && 'Checking…'}
          {update && `Version ${update.version} is available. You have ${current}.`}
          {found && !isChecking && !update && `${APP_NAME} is up to date.`}
        </p>
        {update && (
          <Button
            onClick={() =>
              attempt(async () => void (await unwrap(api.openRelease({ version: update.version }))))
            }
          >
            Open the download page
          </Button>
        )}
      </div>
      <p className="mt-1 text-xs text-muted">
        Asks GitHub for the newest version. {APP_NAME} never does this by itself.
      </p>
    </div>
  );
}

export function Section({
  id,
  title,
  help,
  children,
}: {
  id: string;
  title: string;
  help?: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="mb-8">
      <h2 id={id} className="font-semibold">
        {title}
      </h2>
      {help && <p className="text-xs text-muted">{help}</p>}
      <div className="mt-2">{children}</div>
    </section>
  );
}

/** Saves when you leave the field, so half-typed values never take effect. */
export function SavedField({
  label,
  value,
  onSave,
  className = '',
  ...props
}: Omit<React.ComponentProps<'input'>, 'value' | 'onChange'> & {
  label: string;
  value: string;
  onSave: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  const [saved, setSaved] = useState(value);
  if (value !== saved) {
    setSaved(value);
    setText(value);
  }
  return (
    <label className={`flex flex-col gap-1 text-xs text-muted ${className}`}>
      {label}
      <input
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          if (text === value) return;
          onSave(text);
          // Shows the stored value again if this one was refused.
          setText(value);
        }}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        autoComplete="off"
        spellCheck={false}
        className={`${inputStyle} text-[13px] text-ink`}
        {...props}
      />
    </label>
  );
}

function PasswordField({
  label,
  secret,
  isSet,
}: {
  label: string;
  secret: SettingsSecret;
  isSet: boolean;
}) {
  const [text, setText] = useState('');
  const save = (value: string) =>
    attempt(async () => {
      await unwrap(api.setSettingsSecret({ secret, value }));
      setText('');
      notify({ tone: 'info', message: value ? 'Password saved, encrypted' : 'Password removed' });
    });
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (text) save(text);
      }}
    >
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-muted">
        {label}
        <input
          type="password"
          value={text}
          placeholder={isSet ? 'Saved. Type to replace.' : 'None'}
          onChange={(event) => setText(event.target.value)}
          autoComplete="off"
          className={`${inputStyle} text-[13px] text-ink`}
        />
      </label>
      {text && <Button type="submit">Save</Button>}
      {isSet && !text && <Button onClick={() => save('')}>Remove</Button>}
    </form>
  );
}

function ProxySection() {
  const proxy = useReady((s) => s.settings.proxy);
  const change = (changes: Partial<ProxySettings>) =>
    updateSettings({ proxy: { ...proxy, ...changes } });
  const modes: [ProxySettings['mode'], string][] = [
    ['system', 'Use the system’s proxy'],
    ['none', 'No proxy'],
    ['manual', 'Use this proxy'],
  ];
  return (
    <Section id="proxy" title="Proxy">
      <div role="radiogroup" aria-labelledby="proxy" className="flex flex-wrap gap-x-5">
        {modes.map(([mode, label]) => (
          <label key={mode} className="flex h-7 items-center gap-1.5">
            <input
              type="radio"
              name="proxy-mode"
              checked={proxy.mode === mode}
              onChange={() => change({ mode })}
              className="accent-accent"
            />
            {label}
          </label>
        ))}
      </div>
      {proxy.mode === 'manual' && (
        <div className="mt-2 grid max-w-lg gap-3">
          <div className="flex gap-2">
            <SavedField
              label="Host"
              placeholder="proxy.example.com"
              value={proxy.host}
              onSave={(host) => change({ host })}
              className="flex-1"
            />
            <SavedField
              label="Port"
              value={String(proxy.port)}
              onSave={(text) => {
                const port = Number(text);
                if (Number.isInteger(port) && port >= 1 && port <= 65_535) change({ port });
                else notify({ tone: 'error', message: 'The port must be from 1 to 65535.' });
              }}
              className="w-24"
            />
          </div>
          <SavedField
            label="User name (if the proxy asks for one)"
            value={proxy.username}
            onSave={(username) => change({ username })}
          />
          <PasswordField label="Password" secret={{ kind: 'proxy' }} isSet={proxy.hasPassword} />
          <SavedField
            label="Connect directly to these hosts, separated by commas"
            value={proxy.bypass}
            onSave={(bypass) => change({ bypass })}
          />
        </div>
      )}
    </Section>
  );
}

function MessagesSection() {
  const limit = useReady((s) => s.settings.messageLimit);
  const [least, most] = MESSAGE_LIMITS;
  return (
    <Section
      id="messages"
      title="Message log"
      help="How many messages each open connection keeps. When there are more, the oldest are removed. A change applies from the next time you connect."
    >
      <SavedField
        label="Messages to keep"
        inputMode="numeric"
        value={String(limit)}
        onSave={(text) => {
          const messageLimit = Number(text);
          if (Number.isInteger(messageLimit) && messageLimit >= least && messageLimit <= most) {
            updateSettings({ messageLimit });
          } else notify({ tone: 'error', message: `Enter a number from ${least} to ${most}.` });
        }}
        className="w-32"
      />
    </Section>
  );
}

function CaSection() {
  const files = useReady((s) => s.settings.caCertificates);
  const add = () =>
    attempt(async () => {
      const file = await unwrap(api.chooseFile({}));
      if (file) updateSettings({ caCertificates: [...files, file] });
    });
  return (
    <Section
      id="ca"
      title="CA certificates"
      help="Servers with a certificate from one of these authorities are trusted, as well as those your system trusts. Use PEM files."
    >
      <ul>
        {files.map((file) => (
          <li key={file.fileId} className="flex h-8 max-w-lg items-center gap-2">
            <span className="min-w-0 flex-1 truncate select-text">{file.fileName}</span>
            <Button
              variant="quiet"
              aria-label={`Remove ${file.fileName}`}
              onClick={() =>
                updateSettings({ caCertificates: files.filter((f) => f.fileId !== file.fileId) })
              }
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <Button className="mt-1" onClick={add}>
        <Plus size={14} /> Add certificate
      </Button>
    </Section>
  );
}

function ClientCertificateSection() {
  const certificates = useReady((s) => s.settings.clientCertificates);
  const [host, setHost] = useState('');
  const change = (id: string, changes: Partial<ClientCertificate>) =>
    updateSettings({
      clientCertificates: certificates.map((c) => (c.id === id ? { ...c, ...changes } : c)),
    });
  return (
    <Section
      id="client-certificates"
      title="Client certificates"
      help="Sent only to the host you enter, such as api.example.com, *.example.com or localhost:8443."
    >
      <ul className="max-w-lg space-y-3">
        {certificates.map((certificate) => {
          const { id, format, hasPassphrase } = certificate;
          return (
            <li key={id} className="space-y-2 rounded border border-line p-3">
              <div className="flex items-end gap-2">
                <SavedField
                  label="Host"
                  value={certificate.host}
                  onSave={(next) => change(id, { host: next })}
                  className="flex-1"
                />
                <label className="flex flex-col gap-1 text-xs text-muted">
                  Format
                  <select
                    value={format}
                    onChange={(event) =>
                      change(id, { format: event.target.value === 'pfx' ? 'pfx' : 'pem' })
                    }
                    className={`${inputStyle} text-ink`}
                  >
                    <option value="pem">PEM (two files)</option>
                    <option value="pfx">PFX / PKCS #12</option>
                  </select>
                </label>
                <Button
                  variant="quiet"
                  aria-label={`Remove the certificate for ${certificate.host}`}
                  onClick={() =>
                    updateSettings({
                      clientCertificates: certificates.filter((c) => c.id !== id),
                    })
                  }
                >
                  Remove
                </Button>
              </div>
              <div className="flex items-center">
                <span className="w-20 text-xs text-muted">Certificate</span>
                <FileField
                  label="certificate"
                  file={certificate.certificate}
                  onChange={(file) => change(id, { certificate: file })}
                />
              </div>
              {format === 'pem' && (
                <div className="flex items-center">
                  <span className="w-20 text-xs text-muted">Private key</span>
                  <FileField
                    label="private key"
                    file={certificate.key}
                    onChange={(file) => change(id, { key: file })}
                  />
                </div>
              )}
              <PasswordField
                label="Passphrase"
                secret={{ kind: 'certificate', id }}
                isSet={hasPassphrase}
              />
            </li>
          );
        })}
      </ul>
      <form
        className="mt-2 flex max-w-lg gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (host.trim() === '') return;
          const added: ClientCertificate = {
            id: crypto.randomUUID(),
            host: host.trim(),
            format: 'pem',
            certificate: null,
            key: null,
            hasPassphrase: false,
          };
          updateSettings({ clientCertificates: [...certificates, added] });
          setHost('');
        }}
      >
        <input
          aria-label="Host for a new client certificate"
          placeholder="Host"
          value={host}
          onChange={(event) => setHost(event.target.value)}
          className={`${inputStyle} flex-1`}
        />
        <Button type="submit" disabled={host.trim() === ''}>
          <Plus size={14} /> Add client certificate
        </Button>
      </form>
    </Section>
  );
}
