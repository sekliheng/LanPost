import { useEffect, useRef } from 'react';
import { monaco } from '../lib/monaco.ts';

/** Shows what changed between two texts. Neither can be edited. */
export function DiffEditor({
  before,
  after,
  language,
  label,
}: {
  before: string;
  after: string;
  language: string;
  label: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!container.current) return;
    const editor = monaco.editor.createDiffEditor(container.current, {
      readOnly: true,
      domReadOnly: true,
      originalAriaLabel: `${label}, before`,
      modifiedAriaLabel: `${label}, now`,
      automaticLayout: true,
      renderSideBySide: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      stickyScroll: { enabled: false },
      fontSize: 12,
      lineNumbersMinChars: 4,
      wordWrap: 'on',
      links: false,
      renderOverviewRuler: false,
      fixedOverflowWidgets: true,
    });
    const original = monaco.editor.createModel(before, language);
    const modified = monaco.editor.createModel(after, language);
    editor.setModel({ original, modified });
    return () => {
      // The editor first: parts of it still use the models until they are gone.
      editor.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [before, after, language, label]);
  return <div ref={container} className="h-full min-h-0 w-full select-text" />;
}
