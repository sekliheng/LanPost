import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { cookieSchema, type Cookie } from '../../../shared/cookies.ts';
import { attempt } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { activeWorkspace, useReady } from '../stores/data.ts';
import { closeDialog, openDialog } from '../stores/ui.ts';
import { Button, Checkbox, IconButton, inputStyle, Modal } from './ui.tsx';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function CookiesPage() {
  const workspace = useReady(activeWorkspace);
  const workspaceId = workspace.id;
  const [cookies, setCookies] = useState<Cookie[]>();
  const [error, setError] = useState<string>();
  const [search, setSearch] = useState('');

  useEffect(() => {
    let isCurrent = true;
    const load = () => {
      unwrap(api.listCookies({ workspaceId })).then(
        (list) => isCurrent && (setCookies(list), setError(undefined)),
        (cause: unknown) => isCurrent && setError(messageOf(cause)),
      );
    };
    load();
    const stop = api.onEvent((event) => {
      if (event.type === 'cookies' && event.workspaceId === workspaceId) load();
    });
    return () => {
      isCurrent = false;
      stop();
    };
  }, [workspaceId]);

  const term = search.trim().toLowerCase();
  const shown = (cookies ?? []).filter(({ domain, name }) =>
    `${domain} ${name}`.toLowerCase().includes(term),
  );
  const askToClear = () =>
    openDialog({
      kind: 'confirm',
      title: 'Delete all cookies?',
      message: `This deletes every cookie of the workspace “${workspace.name}”. It cannot be undone.`,
      confirm: 'Delete all',
      run: () => attempt(() => unwrap(api.clearCookies({ workspaceId }))),
    });

  return (
    <div className="p-6">
      <h1 className="text-lg font-semibold">Cookies</h1>
      <p className="mb-4 text-muted">
        Servers set these, and they are sent back with later requests in this workspace. They are
        encrypted and never shared.
      </p>
      <div className="mb-3 flex gap-2">
        <input
          type="search"
          aria-label="Search cookies"
          placeholder="Search by domain or name"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className={`${inputStyle} w-64`}
        />
        <Button onClick={() => openDialog({ kind: 'cookie', workspaceId, cookie: null })}>
          <Plus size={14} /> Add cookie
        </Button>
        {cookies && cookies.length > 0 && (
          <Button variant="quiet" onClick={askToClear}>
            Delete all
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {cookies && shown.length === 0 && (
        <p className="py-6 text-center text-muted">
          {term ? 'No cookie matches.' : 'No cookies yet.'}
        </p>
      )}
      {shown.length > 0 && (
        <table aria-label="Cookies" className="w-full table-fixed border-collapse text-left">
          <thead className="text-xs text-muted">
            <tr>
              {['Domain', 'Path', 'Name', 'Value', 'Expires', 'Flags'].map((title) => (
                <th key={title} className="px-2 py-1 font-normal">
                  {title}
                </th>
              ))}
              <th className="w-16">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((cookie) => (
              <CookieRow
                key={JSON.stringify([cookie.domain, cookie.path, cookie.name])}
                workspaceId={workspaceId}
                cookie={cookie}
              />
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function CookieRow({ workspaceId, cookie }: { workspaceId: string; cookie: Cookie }) {
  const { domain, path, name, value, expiresAt, httpOnly, secure, sameSite, hostOnly } = cookie;
  const flags = [
    httpOnly && 'HttpOnly',
    secure && 'Secure',
    sameSite && `SameSite=${sameSite}`,
    !hostOnly && 'Subdomains',
  ].filter(Boolean);
  const cells = [
    domain,
    path,
    name,
    value,
    expiresAt === null ? 'Session' : dateFormat.format(expiresAt),
    flags.join(', '),
  ];
  return (
    <tr className="border-y border-line">
      {cells.map((text, index) => (
        <td key={index} title={text} className="h-7 truncate px-2 select-text">
          {text}
        </td>
      ))}
      <td className="text-right whitespace-nowrap">
        <IconButton
          label={`Edit ${name}`}
          onClick={() => openDialog({ kind: 'cookie', workspaceId, cookie })}
        >
          <Pencil size={13} />
        </IconButton>
        <IconButton
          label={`Delete ${name}`}
          onClick={() =>
            attempt(() => unwrap(api.deleteCookie({ workspaceId, cookie: { domain, path, name } })))
          }
        >
          <Trash2 size={13} />
        </IconButton>
      </td>
    </tr>
  );
}

/** The browser's date field works in local time, without a zone. */
const toLocal = (time: number) =>
  new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 19);

const blank: Cookie = {
  domain: '',
  path: '/',
  name: '',
  value: '',
  expiresAt: null,
  httpOnly: false,
  secure: false,
  sameSite: '',
  hostOnly: true,
};

export function CookieDialog({
  workspaceId,
  cookie,
}: {
  workspaceId: string;
  cookie: Cookie | null;
}) {
  const [draft, setDraft] = useState(cookie ?? blank);
  const [error, setError] = useState<string>();
  const change = (changes: Partial<Cookie>) => {
    setDraft({ ...draft, ...changes });
    setError(undefined);
  };
  const save = async () => {
    const parsed = cookieSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    const previous = cookie && { domain: cookie.domain, path: cookie.path, name: cookie.name };
    try {
      await unwrap(api.saveCookie({ workspaceId, cookie: parsed.data, previous }));
      closeDialog();
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const text = (label: string, field: 'domain' | 'path' | 'name' | 'value', focus = false) => (
    <label className="flex flex-col gap-1 text-xs text-muted">
      {label}
      <input
        value={draft[field]}
        onChange={(event) => change({ [field]: event.target.value })}
        autoFocus={focus}
        autoComplete="off"
        spellCheck={false}
        className={`${inputStyle} text-[13px] text-ink`}
      />
    </label>
  );
  const flag = (label: string, field: 'httpOnly' | 'secure', isOn = draft[field]) => (
    <label className="flex items-center gap-1.5">
      <Checkbox
        label={label}
        checked={isOn}
        onChange={(event) => change({ [field]: event.target.checked })}
      />
      {label}
    </label>
  );
  return (
    <Modal title={cookie ? 'Edit cookie' : 'Add cookie'} onClose={closeDialog}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {text('Name', 'name', true)}
        {text('Value', 'value')}
        {text('Domain', 'domain')}
        {text('Path', 'path')}
        <label className="flex flex-col gap-1 text-xs text-muted">
          Expires (empty means it stays until deleted)
          <input
            type="datetime-local"
            step={1}
            value={draft.expiresAt === null ? '' : toLocal(draft.expiresAt)}
            onChange={(event) => {
              const time = new Date(event.target.value).getTime();
              change({ expiresAt: Number.isNaN(time) ? null : time });
            }}
            className={`${inputStyle} text-[13px] text-ink`}
          />
        </label>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex items-center gap-1.5">
            <Checkbox
              label="Also send to subdomains"
              checked={!draft.hostOnly}
              onChange={(event) => change({ hostOnly: !event.target.checked })}
            />
            Also send to subdomains
          </label>
          {flag('Only over HTTPS', 'secure')}
          {flag('HttpOnly', 'httpOnly')}
        </div>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button type="submit" variant="primary">
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}
