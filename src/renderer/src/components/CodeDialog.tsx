import { useEffect, useState } from 'react';
import { codeTargets, type CodeTarget } from '../../../shared/transfer/code.ts';
import type { IpcOutput } from '../../../shared/ipc.ts';
import { copyText } from '../lib/actions.ts';
import { api, messageOf, unwrap } from '../lib/api.ts';
import { getReady } from '../stores/data.ts';
import { getTab, tabContent } from '../stores/tabs.ts';
import { closeDialog } from '../stores/ui.ts';
import { CodeEditor } from './CodeEditor.tsx';
import { Button, Checkbox, inputStyle, Modal } from './ui.tsx';

/** Kept until the app closes, because most people use one language. */
let lastTarget: CodeTarget = 'curl';

/** The request in a tab as code, with its unsaved changes. */
export function CodeDialog({ tabId }: { tabId: string }) {
  const [target, setTarget] = useState(lastTarget);
  const [withSecrets, setWithSecrets] = useState(false);
  const [result, setResult] = useState<IpcOutput<'code:generate'>>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    const tab = getTab(tabId);
    if (!tab) return;
    let isCurrent = true;
    const record = getReady().requests.get(tab.recordId ?? '');
    const request = tabContent(tab, record);
    const place = { requestId: tab.recordId, projectId: tab.projectId };
    unwrap(api.generateCode({ ...place, request, target, withSecrets })).then(
      (made) => isCurrent && (setResult(made), setError(undefined)),
      (cause: unknown) => isCurrent && (setError(messageOf(cause)), setResult(undefined)),
    );
    return () => {
      isCurrent = false;
    };
  }, [tabId, target, withSecrets]);

  return (
    <Modal title="Request as code" onClose={closeDialog} size="large">
      <div className="mb-3 flex items-center gap-4">
        <select
          aria-label="Language"
          value={target}
          autoFocus
          onChange={(event) => {
            lastTarget = event.target.value as CodeTarget;
            setTarget(lastTarget);
          }}
          className={`${inputStyle} h-8`}
        >
          {Object.entries(codeTargets).map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-2">
          <Checkbox
            label="Include secrets"
            checked={withSecrets}
            onChange={(event) => setWithSecrets(event.target.checked)}
          />
          Include secrets
        </label>
      </div>
      <div className="h-[45vh] overflow-hidden rounded border border-line">
        {result && (
          <CodeEditor label="Code" value={result.code} language={codeTargets[target].language} />
        )}
        {error && (
          <p role="alert" className="p-4 text-danger">
            {error}
          </p>
        )}
      </div>
      {result && result.notes.length > 0 && (
        <ul aria-label="Notes" className="mt-3 max-h-28 space-y-1 overflow-y-auto text-muted">
          {result.notes.map((note) => (
            <li key={note} className="wrap-anywhere">
              {note}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button onClick={closeDialog}>Close</Button>
        <Button
          variant="primary"
          disabled={!result}
          onClick={() => result && copyText(result.code)}
        >
          Copy
        </Button>
      </div>
    </Modal>
  );
}
