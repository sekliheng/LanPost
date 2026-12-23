import type { ReactNode } from 'react';
import { deleteWorkspace } from '../lib/actions.ts';
import { useReady } from '../stores/data.ts';
import { useUi } from '../stores/ui.ts';
import { Button, Tooltip } from './ui.tsx';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function WorkspacePage({ id }: { id: string }) {
  const workspace = useReady((s) => s.workspaces.find((w) => w.id === id));
  const isLast = useReady((s) => s.workspaces.length === 1);
  const setNaming = useUi((s) => s.setNaming);

  if (!workspace) return <p className="p-8 text-muted">This workspace was deleted.</p>;

  return (
    <div className="max-w-xl p-8">
      <h1 className="mb-4 text-lg font-semibold break-words select-text">{workspace.name}</h1>
      <dl className="mb-6 grid grid-cols-[8rem_1fr] gap-y-1.5">
        <Detail label="Created">{dateFormat.format(workspace.createdAt)}</Detail>
        <Detail label="Last changed">{dateFormat.format(workspace.updatedAt)}</Detail>
      </dl>
      <div className="flex gap-2">
        <Button onClick={() => setNaming(workspace.id)}>Rename</Button>
        {isLast ? (
          <Tooltip label="You need at least one workspace">
            {/* aria-disabled keeps it focusable, so the reason can be read. */}
            <Button variant="danger" aria-disabled className="opacity-50">
              Delete
            </Button>
          </Tooltip>
        ) : (
          <Button variant="danger" onClick={() => void deleteWorkspace(workspace)}>
            Delete
          </Button>
        )}
      </div>
    </div>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="select-text">{children}</dd>
    </>
  );
}
