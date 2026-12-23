import { lazy, Suspense, useState } from 'react';
import { scriptKindLabels, type ScriptToApprove } from '../../../shared/scripts.ts';
import { attempt } from '../lib/actions.ts';
import { api, unwrap } from '../lib/api.ts';
import { personName } from '../lib/sharing.ts';
import { closeDialog } from '../stores/ui.ts';
import { CodeEditor } from './CodeEditor.tsx';
import { Button, Modal } from './ui.tsx';

const DiffEditor = lazy(async () => ({
  default: (await import('./DiffEditor.tsx')).DiffEditor,
}));

const titleOf = ({ name, kind }: ScriptToApprove) => `${name} · ${scriptKindLabels[kind]}`;

function originOf({ author, previous }: ScriptToApprove): string {
  const isNew = previous === null;
  if (author === null) {
    return `It came from an imported file${isNew ? '' : ', and differs from what ran here before'}.`;
  }
  const name = personName(author);
  if (name === 'You') return 'It is based on a script from someone else.';
  return isNew ? `${name} wrote it.` : `${name} changed it since it last ran here.`;
}

/** Nothing written by someone else runs before the user has seen it. */
export function ApproveScriptsDialog({
  scripts,
  run,
}: {
  scripts: readonly ScriptToApprove[];
  run: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [isBusy, setBusy] = useState(false);
  const script = scripts[index];
  const isSingle = scripts.length === 1;
  const allow = () => {
    setBusy(true);
    attempt(async () => {
      try {
        const sources = [...new Set(scripts.map(({ source }) => source))];
        await unwrap(api.approveScripts({ sources }));
      } catch (error) {
        setBusy(false);
        throw error;
      }
      closeDialog();
      run();
    });
  };
  if (!script) return null;
  return (
    <Modal
      title={isSingle ? 'Run this script?' : `Run these ${scripts.length} scripts?`}
      size="large"
      onClose={closeDialog}
    >
      <p className="mb-3">
        {isSingle ? 'You did not write this script.' : 'You did not write these scripts.'} A script
        cannot reach your files or the network by itself, but it can read your variables, secrets
        included, and change what is sent and where.
      </p>
      {!isSingle && (
        <div className="mb-2 flex items-center gap-2">
          <label htmlFor="script-to-approve" className="sr-only">
            Script to look at
          </label>
          <select
            id="script-to-approve"
            value={index}
            onChange={(event) => setIndex(Number(event.target.value))}
            className="h-7 min-w-0 flex-1 rounded border border-line bg-canvas px-2"
          >
            {scripts.map((each, position) => (
              <option key={position} value={position}>
                {titleOf(each)}
              </option>
            ))}
          </select>
          <Button disabled={index === 0} onClick={() => setIndex(index - 1)}>
            Previous
          </Button>
          <Button disabled={index === scripts.length - 1} onClick={() => setIndex(index + 1)}>
            Next
          </Button>
        </div>
      )}
      {isSingle && <h3 className="font-semibold wrap-anywhere">{titleOf(script)}</h3>}
      <p className="mb-2 text-xs text-muted">{originOf(script)}</p>
      <div className="h-[45vh] rounded border border-line">
        {script.previous === null ? (
          <CodeEditor
            key={index}
            label={titleOf(script)}
            language="javascript"
            value={script.source}
          />
        ) : (
          <Suspense>
            <DiffEditor
              label={titleOf(script)}
              language="javascript"
              before={script.previous}
              after={script.source}
            />
          </Suspense>
        )}
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        <p className="min-w-0 flex-1 text-xs text-muted">You are asked again if one changes.</p>
        <Button autoFocus onClick={closeDialog}>
          Cancel
        </Button>
        <Button variant="primary" disabled={isBusy} onClick={allow}>
          {isSingle ? 'Allow and run' : 'Allow all and run'}
        </Button>
      </div>
    </Modal>
  );
}
