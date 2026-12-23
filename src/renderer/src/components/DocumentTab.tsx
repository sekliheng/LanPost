import { Link2 } from 'lucide-react';
import { useDeferredValue, useRef } from 'react';
import { linkToRequest } from '../../../shared/documentLinks.ts';
import type { Tab } from '../../../shared/tabs.ts';
import { editDocument, saveCopy, saveTab, shortcutText } from '../lib/actions.ts';
import { useCanEdit } from '../lib/sharing.ts';
import { useTabMemory } from '../lib/useTabMemory.ts';
import { useReady } from '../stores/data.ts';
import { isUnsaved } from '../stores/tabs.ts';
import { openDialog } from '../stores/ui.ts';
import { CodeEditor, type EditorHandle } from './CodeEditor.tsx';
import { Markdown } from './Markdown.tsx';
import { SharedStatus } from './SharedStatus.tsx';
import { Button, Tooltip } from './ui.tsx';

const views = [
  ['edit', 'Edit'],
  ['both', 'Both'],
  ['preview', 'Preview'],
] as const;

export function DocumentTab({ tab }: { tab: Tab }) {
  const record = useReady((s) => s.documents.get(tab.recordId ?? ''));
  const canEdit = useCanEdit(record && (record.projectId ?? record.id));
  const text = tab.text ?? record?.content ?? '';
  const [view, setView] = useTabMemory<(typeof views)[number][0]>(
    `${tab.id}:view`,
    text === '' ? 'edit' : 'preview',
  );
  const editor = useRef<EditorHandle>(null);
  // Typing stays quick while a long document is drawn.
  const shown = useDeferredValue(text);
  // Unsaved text stays editable if the owner goes offline. It can then be saved as a copy.
  const canType = canEdit || tab.text !== null;
  const isEditorShown = view !== 'preview' && canType;
  const projectId = record?.projectId ?? null;

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center gap-2 p-2">
        <h1 className="min-w-0 flex-1 truncate px-1 text-sm font-semibold">
          {record?.name ?? 'Deleted document'}
        </h1>
        {isEditorShown && projectId !== null && (
          <Button
            className="h-8"
            onClick={() =>
              openDialog({
                kind: 'pick-request',
                projectId,
                choose: ({ id, name }) => editor.current?.insert(linkToRequest(id, name)),
              })
            }
          >
            <Link2 size={14} /> Link to request
          </Button>
        )}
        {canType && (
          <div role="group" aria-label="View" className="flex rounded border border-line">
            {views.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => setView(id)}
                className={`h-7.5 px-2.5 ${view === id ? 'bg-selected' : 'text-muted hover:bg-raised'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {canEdit || !record ? (
          <Tooltip label={`Save (${shortcutText('save')})`}>
            <Button className="h-8" disabled={!isUnsaved(tab)} onClick={() => saveTab(tab.id)}>
              Save
            </Button>
          </Tooltip>
        ) : (
          <Button className="h-8" onClick={() => saveCopy(tab.id)}>
            Save a copy…
          </Button>
        )}
      </div>
      <SharedStatus tab={tab} record={record} />
      <div className="flex min-h-0 flex-1 border-t border-line">
        {isEditorShown && (
          <div className="min-w-0 flex-1">
            <CodeEditor
              label="Document text, in Markdown"
              language="markdown"
              placeholder="Write here. Markdown works: # Heading, **bold**, - list"
              value={text}
              onChange={(next) => editDocument(tab.id, next)}
              handleRef={editor}
            />
          </div>
        )}
        {(view !== 'edit' || !canType) && (
          <section
            aria-label="Preview"
            tabIndex={0}
            className={`min-w-0 flex-1 overflow-y-auto p-6 ${isEditorShown ? 'border-l border-line' : ''}`}
          >
            {shown.trim() === '' ? (
              <p className="text-muted">This document is empty.</p>
            ) : (
              <Markdown text={shown} projectId={projectId} />
            )}
          </section>
        )}
      </div>
    </div>
  );
}
