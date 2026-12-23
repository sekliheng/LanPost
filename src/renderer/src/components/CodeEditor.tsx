import { useEffect, useEffectEvent, useRef } from 'react';
import { variablePattern } from '../../../shared/variables.ts';
import { describeVariable, useVariables } from '../lib/variables.ts';
import { monaco } from '../lib/monaco.ts';

/** Wrapping one extremely long line makes the editor very slow. */
const LONGEST_WRAPPED_LINE = 20_000;
const hasLongLine = (text: string) =>
  text.split('\n').some((line) => line.length > LONGEST_WRAPPED_LINE);

const MOST_MARKS = 1000;
const escapeMarkdown = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|<>~&:]/g, '\\$&');

export type EditorHandle = {
  find: () => void;
  /** Puts text where the cursor is. */
  insert: (text: string) => void;
  /** Adds lines at the end. */
  append: (text: string) => void;
};

export function CodeEditor({
  value,
  language,
  label,
  onChange,
  placeholder,
  handleRef,
  marksVariables = false,
}: {
  value: string;
  language: string;
  label: string;
  /** Leave out for a read-only view. */
  onChange?: (value: string) => void;
  placeholder?: string;
  handleRef?: React.RefObject<EditorHandle | null>;
  /** Marks variables, and shows their value under the mouse. */
  marksVariables?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const variables = useVariables();
  const marks = useRef<monaco.editor.IEditorDecorationsCollection>(null);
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
    marks.current = created.createDecorationsCollection();
    if (handleRef) {
      handleRef.current = {
        find: () => {
          created.focus();
          void created.getAction('actions.find')?.run();
        },
        insert: (text) => {
          const range = created.getSelection();
          if (range) created.executeEdits('insert', [{ range, text, forceMoveMarkers: true }]);
          created.focus();
        },
        append: (text) => {
          const model = created.getModel();
          if (!model) return;
          const range = model.getFullModelRange().collapseToEnd();
          const start = range.endColumn > 1 ? '\n' : '';
          created.executeEdits('append', [{ range, text: `${start}${text}\n` }]);
          const end = model.getFullModelRange().getEndPosition();
          created.setPosition(end);
          created.revealPosition(end);
          created.focus();
        },
      };
    }
    const subscription = created.onDidChangeModelContent(() => report(created.getValue()));
    return () => {
      subscription.dispose();
      // The editor first: parts of it still use the model until they are gone.
      const model = created.getModel();
      created.dispose();
      model?.dispose();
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
    if (!model || !marksVariables || !variables) return;
    const found = [...value.matchAll(variablePattern)].slice(0, MOST_MARKS).map((match) => {
      const info = describeVariable(variables, match[1]?.trim() ?? '');
      const [start, end] = [match.index, match.index + match[0].length].map((offset) =>
        model.getPositionAt(offset),
      );
      const note =
        info.source === 'Not defined' ? 'Not defined. It is sent as it is.' : info.source;
      return {
        range: monaco.Range.fromPositions(start as monaco.IPosition, end),
        options: {
          inlineClassName: info.isMissing ? 'variable-missing' : 'variable',
          hoverMessage: [note, info.value]
            .filter((text) => text !== '')
            .map((text) => ({ value: escapeMarkdown(text.slice(0, 1000)) })),
        },
      };
    });
    marks.current?.set(found);
  }, [value, variables, marksVariables]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (model) monaco.editor.setModelLanguage(model, language);
  }, [language]);

  return <div ref={container} className="h-full min-h-0 w-full select-text" />;
}
