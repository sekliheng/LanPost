import { Dialog } from 'radix-ui';
import { useState } from 'react';
import { recordNameSchema } from '../../../shared/records.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { openWorkspace } from '../lib/actions.ts';
import { useReady } from '../stores/data.ts';
import { useUi } from '../stores/ui.ts';
import { Button } from './ui.tsx';

/** Creates or renames a workspace, depending on `naming` in the UI store. */
export function WorkspaceNameDialog() {
  const naming = useUi((s) => s.naming);
  const setNaming = useUi((s) => s.setNaming);
  return (
    <Dialog.Root open={naming !== undefined} onOpenChange={(open) => !open && setNaming(undefined)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-[20%] left-1/2 z-50 w-96 -translate-x-1/2 rounded-lg border border-line bg-raised p-4 shadow-xl"
        >
          {naming !== undefined && <NameForm key={naming} naming={naming} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function NameForm({ naming }: { naming: string }) {
  const setNaming = useUi((s) => s.setNaming);
  const workspace = useReady((s) => s.workspaces.find((w) => w.id === naming));
  const [name, setName] = useState(workspace?.name ?? '');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const isNew = naming === 'new';

  const save = async () => {
    const parsed = recordNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    setSaving(true);
    try {
      if (isNew) {
        const created = await unwrap(api.createWorkspace({ name: parsed.data }));
        openWorkspace(created.id);
      } else {
        await unwrap(api.renameWorkspace({ id: naming, name: parsed.data }));
      }
      setNaming(undefined);
    } catch (cause) {
      setError(messageOf(cause));
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Dialog.Title className="mb-3 text-sm font-semibold">
        {isNew ? 'New workspace' : 'Rename workspace'}
      </Dialog.Title>
      <label htmlFor="workspace-name" className="mb-1 block text-muted">
        Name
      </label>
      <input
        id="workspace-name"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
          setError(undefined);
        }}
        onFocus={(event) => event.target.select()}
        autoFocus
        autoComplete="off"
        aria-invalid={error !== undefined}
        aria-describedby={error ? 'workspace-name-error' : undefined}
        className="h-8 w-full rounded border border-line bg-canvas px-2 select-text"
      />
      {error && (
        <p id="workspace-name-error" role="alert" className="mt-1.5 text-danger">
          {error}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={() => setNaming(undefined)}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={saving}>
          {isNew ? 'Create' : 'Rename'}
        </Button>
      </div>
    </form>
  );
}
