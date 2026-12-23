import { useRef } from 'react';
import type { RequestContent } from '../../../shared/requests.ts';
import {
  scriptKindLabels,
  SCRIPT_TIME_MS,
  snippets,
  type ScriptKind,
} from '../../../shared/scripts.ts';
import { useTabMemory } from '../lib/useTabMemory.ts';
import { CodeEditor, type EditorHandle } from './CodeEditor.tsx';
import { Button, Menu } from './ui.tsx';

type Scripts = Pick<RequestContent, 'preRequestScript' | 'testScript'>;

const kinds: readonly ScriptKind[] = ['preRequest', 'test'];
const fieldOf = { preRequest: 'preRequestScript', test: 'testScript' } as const;
const helpOf: Record<ScriptKind, string> = {
  preRequest: 'Runs before the request is sent. If it fails, nothing is sent.',
  test: 'Runs after the response has arrived.',
};

/** Both scripts of a request, folder or project, one at a time. */
export function ScriptsEditor({
  memoryKey,
  scripts,
  onChange,
}: {
  /** Remembers which of the two is shown. */
  memoryKey: string;
  scripts: Scripts;
  /** Leave out for a read-only view. */
  onChange?: (changes: Partial<Scripts>) => void;
}) {
  const first: ScriptKind =
    scripts.preRequestScript.trim() === '' && scripts.testScript.trim() !== ''
      ? 'test'
      : 'preRequest';
  const [kind, setKind] = useTabMemory(memoryKey, first);
  const editor = useRef<EditorHandle>(null);
  const field = fieldOf[kind];
  return (
    <>
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 px-2">
        <div role="group" aria-label="Script to show" className="flex gap-1">
          {kinds.map((option) => (
            <Button
              key={option}
              variant="quiet"
              aria-pressed={kind === option}
              className={`h-6 px-2 text-xs ${kind === option ? 'bg-selected text-ink' : ''}`}
              onClick={() => setKind(option)}
            >
              {scriptKindLabels[option]}
              {scripts[fieldOf[option]].trim() ? ' •' : ''}
            </Button>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate px-2 text-xs text-muted">
          {helpOf[kind]} It may take up to {SCRIPT_TIME_MS / 1000} seconds.
        </span>
        {onChange && (
          <Menu
            align="end"
            entries={snippets[kind].map(({ label, code }) => ({
              label,
              run: () => editor.current?.append(code),
            }))}
          >
            <Button className="h-6 px-2 text-xs">Add an example</Button>
          </Menu>
        )}
      </div>
      <div className="min-h-0 flex-1 border-t border-line">
        <CodeEditor
          key={kind}
          label={scriptKindLabels[kind]}
          language="javascript"
          value={scripts[field]}
          placeholder={
            kind === 'test'
              ? "pm.test('Status is 200', () => pm.response.to.have.status(200));"
              : "pm.environment.set('name', 'value');"
          }
          handleRef={editor}
          {...(onChange && { onChange: (next: string) => onChange({ [field]: next }) })}
        />
      </div>
    </>
  );
}
