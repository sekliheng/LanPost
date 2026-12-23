import { useEffect, useEffectEvent, useRef } from 'react';
import { monaco } from '../lib/monaco.ts';

/** Wrapping one extremely long line makes the editor very slow. */
const LONGEST_WRAPPED_LINE = 20_000;
const hasLongLine = (text: string) =>
  text.split('\n').some((line) => line.length > LONGEST_WRAPPED_LINE);

export type EditorHandle = { find: () => void };

export function CodeEditor({
  value,
  language,
  label,
  onChange,
  placeholder,
  handleRef,
}: {
  value: string;
  language: string;
  label: string;
  /** Leave out for a read-only view. */
  onChange?: (value: string) => void;
  placeholder?: string;
  handleRef?: React.RefObject<EditorHandle | null>;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const isReadOnly = onChange === undefined;
  const report = useEffectEvent((text: string) => {
    if (text !== value) onChange?.(text);
  });
  const create = useEffectEvent((element: HTMLDivElement) =>
    monaco.editor.create(element, {
      value,
      language,
      readOnly: isReadOnly,
      domReadOnly: isReadOnly,
      ariaLabel: label,
      placeholder: placeholder ?? '',
      automaticLayout: true,
      wordWrap: hasLongLine(value) ? 'off' : 'on',
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      stickyScroll: { enabled: false },
      fontSize: 12,
      lineNumbersMinChars: 4,
      folding: true,
      tabSize: 2,
      renderLineHighlight: isReadOnly ? 'none' : 'line',
      // Suggestions and symbols would only repeat words already in the text.
      wordBasedSuggestions: 'off',
      unicodeHighlight: { ambiguousCharacters: false },
      // The app never opens web pages.
      links: false,
      padding: { top: 6 },
      fixedOverflowWidgets: true,
    }),
  );

  useEffect(() => {
    if (!container.current) return;
    const created = create(container.current);
    editor.current = created;
    if (handleRef) {
      handleRef.current = {
        find: () => {
          created.focus();
          void created.getAction('actions.find')?.run();
        },
      };
    }
    const subscription = created.onDidChangeModelContent(() => report(created.getValue()));
    return () => {
      subscription.dispose();
      created.getModel()?.dispose();
      created.dispose();
      editor.current = null;
      if (handleRef) handleRef.current = null;
    };
  }, [handleRef]);

  useEffect(() => {
    const current = editor.current;
    if (!current || current.getValue() === value) return;
    current.setValue(value);
    current.updateOptions({ wordWrap: hasLongLine(value) ? 'off' : 'on' });
  }, [value]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (model) monaco.editor.setModelLanguage(model, language);
  }, [language]);

  return <div ref={container} className="h-full min-h-0 w-full select-text" />;
}
