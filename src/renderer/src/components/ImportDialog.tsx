import { FileUp } from 'lucide-react';
import { useState } from 'react';
import type { ImportPreview } from '../../../shared/ipc.ts';
import type { RecordRef } from '../../../shared/records.ts';
import type { ReportEntry } from '../../../shared/transfer/report.ts';
import { importCurl, openPage } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { hostOf, useIsShared } from '../lib/sharing.ts';
import { activeWorkspace, inOrder, useReady } from '../stores/data.ts';
import { closeDialog, useUi } from '../stores/ui.ts';
import { ReportList } from './ReportList.tsx';
import { Button, Checkbox, inputStyle, Modal, Note } from './ui.tsx';

interface Done {
  title: string;
  message: string;
  report: readonly ReportEntry[];
  item: RecordRef | null;
}

const countLabels = {
  folders: ['folder', 'folders'],
  requests: ['request', 'requests'],
  examples: ['example', 'examples'],
  environments: ['environment', 'environments'],
  documents: ['document', 'documents'],
  variables: ['variable', 'variables'],
} as const;

function describeCounts(counts: ImportPreview['counts']): string {
  const parts = (Object.keys(countLabels) as (keyof typeof countLabels)[])
    .filter((key) => counts[key] > 0)
    .map((key) => `${counts[key]} ${countLabels[key][counts[key] === 1 ? 0 : 1]}`);
  return parts.length === 0 ? 'Nothing inside' : parts.join(', ');
}

/** Choose a file, look at what will come of it, then import it. */
export function ImportDialog() {
  const [preview, setPreview] = useState<ImportPreview>();
  const [done, setDone] = useState<Done>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [command, setCommand] = useState('');

  const run = (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError(undefined);
    work()
      .catch((cause: unknown) => setError(messageOf(cause)))
      .finally(() => setBusy(undefined));
  };
  const forget = () => {
    if (preview) void api.forgetImport({ importId: preview.importId });
  };
  const failure = error && (
    <Note role="alert" className="select-text wrap-anywhere">
      {error}
    </Note>
  );

  if (done) {
    const { item } = done;
    return (
      <Modal title={done.title} onClose={closeDialog} size="wide">
        <div role="status" className="max-h-[60vh] space-y-4 overflow-y-auto">
          <p className="wrap-anywhere">{done.message}</p>
          <ReportList entries={done.report} />
        </div>
        <div className="mt-4 flex justify-end gap-2">
          {item && (
            <Button
              onClick={() => {
                closeDialog();
                openPage(item.type === 'environment' ? 'environment' : 'project', item.id);
              }}
            >
              Open {item.type}
            </Button>
          )}
          <Button variant="primary" autoFocus onClick={closeDialog}>
            Done
          </Button>
        </div>
      </Modal>
    );
  }

  if (preview) {
    return (
      <PreviewStep
        preview={preview}
        failure={failure}
        isBusy={busy !== undefined}
        onCancel={() => {
          forget();
          closeDialog();
        }}
        onImport={(workspaceId, projectId, isTrusted) =>
          run('Importing…', async () => {
            const { importId, name, kind, report, counts } = preview;
            const input = { importId, workspaceId, projectId, isTrusted };
            const { item, turnedOff } = await unwrap(api.confirmImport(input));
            const views = { project: 'projects', environment: 'environments' } as const;
            if (kind !== 'globals') useUi.setState({ sidebarView: views[kind] });
            setDone({
              title: 'Import finished',
              message:
                kind === 'globals'
                  ? `${describeCounts(counts)} added to your global variables.${
                      turnedOff > 0
                        ? ` ${turnedOff} had a name you already use, so they are turned off.`
                        : ''
                    }`
                  : `“${name}” was imported: ${describeCounts(counts)}.`,
              report,
              item,
            });
          })
        }
      />
    );
  }

  return (
    <Modal title="Import" onClose={closeDialog} size="wide">
      <div className="space-y-4">
        <section aria-label="File">
          <p className="mb-2">
            A Postman collection or environment (v2.1), an OpenAPI 3 file, or a project backup.
          </p>
          <Button
            variant="primary"
            autoFocus
            disabled={busy !== undefined}
            onClick={() =>
              run('Reading the file…', async () => {
                setPreview((await unwrap(api.chooseImport())) ?? undefined);
              })
            }
          >
            <FileUp size={14} /> Choose a file…
          </Button>
        </section>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            run('Reading the command…', async () => {
              const report = await importCurl(command);
              if (report.length === 0) return closeDialog();
              setDone({
                title: 'Import finished',
                message: 'The request is open in a new tab.',
                report,
                item: null,
              });
            });
          }}
        >
          <label htmlFor="curl-command" className="mb-1 block">
            Or paste a cURL command
          </label>
          <textarea
            id="curl-command"
            value={command}
            onChange={(event) => setCommand(event.target.value)}
            placeholder="curl https://localhost:3000/users -H 'Accept: application/json'"
            rows={5}
            spellCheck={false}
            className={`${inputStyle} h-auto w-full resize-y py-1.5 font-mono text-xs`}
          />
          <p className="mt-1 text-xs text-muted">
            It is only read, not run. You can also paste it in the URL field of a request.
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <Button onClick={closeDialog}>Cancel</Button>
            <Button type="submit" disabled={busy !== undefined || command.trim() === ''}>
              Import command
            </Button>
          </div>
        </form>
        <p role="status" className="text-muted">
          {busy}
        </p>
        {failure}
      </div>
    </Modal>
  );
}

function PreviewStep({
  preview,
  failure,
  isBusy,
  onCancel,
  onImport,
}: {
  preview: ImportPreview;
  failure: React.ReactNode;
  isBusy: boolean;
  onCancel: () => void;
  onImport: (workspaceId: string, projectId: string | null, isTrusted: boolean) => void;
}) {
  const { kind, name, format, fileName, counts, report, hasScripts } = preview;
  const [isTrusted, setTrusted] = useState(false);
  const workspace = useReady(activeWorkspace);
  const all = useReady((s) => s.projects);
  // An import can only go in a project of our own.
  const projects = inOrder(all.values()).filter(
    (project) => project.workspaceId === workspace.id && hostOf(project.id) === null,
  );
  const [projectId, setProjectId] = useState(projects[0]?.id ?? null);
  const isShared = useIsShared(projectId) && kind === 'environment';
  const needsProject = kind === 'environment' && projectId === null;
  return (
    <Modal title={`Import “${name}”?`} onClose={onCancel} size="wide">
      <div className="max-h-[60vh] space-y-4 overflow-y-auto">
        <p className="wrap-anywhere">
          {format} from {fileName}: {describeCounts(counts)}.
          {kind === 'project' && ` It becomes a new project in “${workspace.name}”.`}
        </p>
        {kind === 'environment' && projects.length > 0 && (
          <div>
            <label htmlFor="import-project" className="mb-1 block text-muted">
              Add this environment to
            </label>
            <select
              id="import-project"
              value={projectId ?? ''}
              onChange={(event) => setProjectId(event.target.value)}
              className={`${inputStyle} h-8 w-full`}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {needsProject && (
          <Note tone="warning" role="alert">
            An environment belongs to a project. Create a project first.
          </Note>
        )}
        {isShared && (
          <Note tone="warning" role="alert">
            This project is shared. Everyone with access will see these values, except those of
            secret variables.
          </Note>
        )}
        {hasScripts && (
          <label className="flex items-start gap-2">
            <Checkbox
              label="I trust the scripts in this file"
              className="mt-0.5"
              checked={isTrusted}
              onChange={(event) => setTrusted(event.target.checked)}
            />
            <span>
              I trust the scripts in this file
              <span className="block text-xs text-muted">
                Otherwise you are shown each script before it runs for the first time.
              </span>
            </span>
          </label>
        )}
        <ReportList entries={report} />
        {report.length === 0 && <p className="text-muted">Everything in it can be imported.</p>}
        {failure}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          variant="primary"
          autoFocus
          disabled={isBusy || needsProject}
          onClick={() =>
            onImport(workspace.id, kind === 'environment' ? projectId : null, isTrusted)
          }
        >
          {isBusy ? 'Importing…' : 'Import'}
        </Button>
      </div>
    </Modal>
  );
}
