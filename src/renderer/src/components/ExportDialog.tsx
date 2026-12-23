import { useState } from 'react';
import type { ExportFormat, IpcOutput } from '../../../shared/ipc.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { useReady } from '../stores/data.ts';
import { closeDialog } from '../stores/ui.ts';
import { ReportList } from './ReportList.tsx';
import { SecretWarnings } from './SecretWarnings.tsx';
import { Button, Checkbox, Modal } from './ui.tsx';

const formats: Record<ExportFormat, { label: string; note: string }> = {
  backup: {
    label: 'Project backup',
    note: 'Everything in the project. You can import it again here.',
  },
  postman: {
    label: 'Postman collection v2.1',
    note: 'Requests, folders, examples and project variables, for other tools.',
  },
  docs: {
    label: 'API docs as one HTML page',
    note: 'For reading in a browser. It works without the internet.',
  },
};

export function ExportDialog({
  projectId,
  format: first = 'backup',
}: {
  projectId: string;
  format?: ExportFormat;
}) {
  const project = useReady((s) => s.projects.get(projectId));
  const [format, setFormat] = useState(first);
  const [isAsked, setAsked] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<NonNullable<IpcOutput<'export:project'>>>();
  if (!project) return null;
  const canHoldSecrets = format !== 'docs';
  const withSecrets = isAsked && canHoldSecrets;

  const run = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const saved = await unwrap(api.exportProject({ projectId, format, withSecrets }));
      if (saved) setDone(saved);
    } catch (cause) {
      setError(messageOf(cause));
    }
    setBusy(false);
  };

  if (done) {
    return (
      <Modal title="Export finished" onClose={closeDialog} size="wide">
        <div role="status" className="max-h-[60vh] space-y-4 overflow-y-auto">
          <p className="wrap-anywhere">Saved as “{done.fileName}”.</p>
          <ReportList entries={done.report} />
        </div>
        <div className="mt-4 flex justify-end">
          <Button variant="primary" autoFocus onClick={closeDialog}>
            Done
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Export “${project.name}”`} onClose={closeDialog} size="wide">
      <div className="max-h-[60vh] space-y-4 overflow-y-auto">
        <fieldset className="space-y-2">
          <legend className="sr-only">Format</legend>
          {(Object.keys(formats) as ExportFormat[]).map((name) => (
            <label key={name} className="flex items-start gap-2">
              <input
                type="radio"
                name="export-format"
                checked={format === name}
                onChange={() => setFormat(name)}
                className="mt-0.5 accent-accent"
              />
              <span>
                <span className="font-medium">{formats[name].label}</span>
                <span className="block text-muted">{formats[name].note}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {canHoldSecrets ? (
          <div>
            <label className="flex items-center gap-2">
              <Checkbox
                label="Include passwords, tokens and secret variables"
                checked={isAsked}
                onChange={(event) => setAsked(event.target.checked)}
              />
              Include passwords, tokens and secret variables
            </label>
            {withSecrets && (
              <p role="alert" className="mt-2 text-danger">
                The file will hold them as plain text, along with cookies in examples and values
                that only this computer uses. Anyone who gets the file can use them.
              </p>
            )}
          </div>
        ) : (
          <p className="text-muted">Secrets are never part of the docs.</p>
        )}
        {!withSecrets && (
          <SecretWarnings
            rootId={projectId}
            what="project"
            advice="They will be in the file. To keep a value out, put it in a secret variable or in the auth settings."
          />
        )}
        {error && (
          <p role="alert" className="text-danger wrap-anywhere">
            {error}
          </p>
        )}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={closeDialog}>Cancel</Button>
        <Button
          variant={withSecrets ? 'danger' : 'primary'}
          disabled={isBusy}
          onClick={() => void run()}
        >
          {withSecrets ? 'Export with secrets…' : 'Export…'}
        </Button>
      </div>
    </Modal>
  );
}
